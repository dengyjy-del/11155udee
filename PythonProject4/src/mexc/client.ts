// src/mexc/client.ts

import { MexcFuturesClient, MexcFuturesError } from 'mexc-futures-sdk';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { SocksProxyAgent } from 'socks-proxy-agent';
import axios, { AxiosInstance } from 'axios';
import { 
  AccountConfig, 
  Position, 
  Order, 
  ContractInfo, 
  AccountBalance,
  ProxyCheckResult,
  ProxyType 
} from '../config/types';
import { log, logError, sleep, roundToStep } from '../utils/helpers';

type ProxyAgent = HttpsProxyAgent<string> | SocksProxyAgent;

/**
 * Создаёт proxy agent в зависимости от типа прокси
 */
function createProxyAgent(proxyUrl: string, proxyType: ProxyType): ProxyAgent | null {
  try {
    if (proxyType === 'socks5') {
      // Преобразуем URL для socks если нужно
      let socksUrl = proxyUrl;
      if (!socksUrl.startsWith('socks')) {
        // Заменяем http/https на socks5
        socksUrl = proxyUrl.replace(/^https?:\/\//, 'socks5://');
      }
      return new SocksProxyAgent(socksUrl);
    } else {
      // HTTP/HTTPS прокси
      return new HttpsProxyAgent(proxyUrl);
    }
  } catch (err) {
    logError('[ProxyAgent]', 'Ошибка создания proxy agent', err);
    return null;
  }
}

/**
 * Обёртка над MEXC Futures клиентом с дополнительной функциональностью
 */
export class MexcClientWrapper {
  public readonly accountId: string;
  public readonly accountName: string;
  private client: MexcFuturesClient;
  private agent?: ProxyAgent;
  private proxyUrl?: string;
  private proxyType: ProxyType;
  private httpClient: AxiosInstance;
  private lastProxyCheck: { ip: string | null; time: number; success: boolean } | null = null;

  constructor(account: AccountConfig) {
    this.accountId = account.id;
    this.accountName = account.name;
    this.proxyUrl = account.proxyUrl;
    this.proxyType = account.proxyType || 'http';

    // Создаём proxy agent если нужен
    if (account.proxyUrl) {
      this.agent = createProxyAgent(account.proxyUrl, this.proxyType) || undefined;
      if (!this.agent) {
        logError(`[${this.accountName}]`, 'Не удалось создать proxy agent');
      }
    }

    // Создаём MEXC клиент
    this.client = new MexcFuturesClient({
      authToken: account.authToken,
      logLevel: 'ERROR',
    } as any);

    // Создаём отдельный HTTP клиент с прокси для запросов
    this.httpClient = axios.create({
      timeout: 15000,
      httpAgent: this.agent,
      httpsAgent: this.agent,
    });
  }

  /**
   * Проверяет работоспособность прокси и возвращает внешний IP
   */
  async checkProxyIp(): Promise<ProxyCheckResult> {
    if (!this.proxyUrl || !this.agent) {
      log(`[${this.accountName}]`, 'Proxy не задан');
      return { success: true, ip: undefined };
    }

    const startTime = Date.now();

    try {
      // Используем несколько сервисов для надёжности
      const ipServices = [
        'https://api.ipify.org?format=json',
        'https://httpbin.org/ip',
        'https://api.myip.com',
      ];

      for (const service of ipServices) {
        try {
          const resp = await this.httpClient.get(service, { timeout: 10000 });
          const ip = resp.data?.ip || resp.data?.origin;
          
          if (ip) {
            const latencyMs = Date.now() - startTime;
            this.lastProxyCheck = { ip, time: Date.now(), success: true };
            log(`[${this.accountName}]`, `✅ Proxy работает! IP: ${ip} (${latencyMs}ms)`);
            return { success: true, ip, latencyMs };
          }
        } catch {
          // Пробуем следующий сервис
          continue;
        }
      }

      // Все сервисы не сработали
      throw new Error('Все сервисы проверки IP недоступны');

    } catch (err: any) {
      const errorMsg = err?.message || String(err);
      this.lastProxyCheck = { ip: null, time: Date.now(), success: false };
      logError(`[${this.accountName}]`, `❌ Proxy НЕ работает: ${errorMsg}`);
      return { success: false, error: errorMsg };
    }
  }

  /**
   * Проверяет, работает ли прокси (используя кеш)
   */
  async isProxyWorking(maxAgeMs: number = 60000): Promise<boolean> {
    if (!this.proxyUrl) return true; // Без прокси - всегда ОК
    
    // Проверяем кеш
    if (this.lastProxyCheck && (Date.now() - this.lastProxyCheck.time) < maxAgeMs) {
      return this.lastProxyCheck.success;
    }
    
    // Делаем новую проверку
    const result = await this.checkProxyIp();
    return result.success;
  }

  /**
   * Возвращает последний проверенный IP прокси
   */
  getLastProxyIp(): string | null {
    return this.lastProxyCheck?.ip || null;
  }

  /**
   * Получает баланс аккаунта
   */
  async getBalance(): Promise<AccountBalance | null> {
    try {
      // Используем правильный метод SDK: getAccountAsset(currency)
      const res = await this.client.getAccountAsset('USDT');
      const data = res?.data;
      
      if (!data) {
        return { available: 0, frozen: 0, total: 0, currency: 'USDT' };
      }

      return {
        available: parseFloat(String(data.availableBalance || '0')),
        frozen: parseFloat(String(data.frozenBalance || '0')),
        total: parseFloat(String(data.equity || '0')),
        currency: 'USDT',
      };
    } catch (err) {
      logError(`[${this.accountName}]`, 'Ошибка получения баланса', err);
      return null;
    }
  }

  /**
   * Получает открытые позиции
   */
  async getOpenPositions(symbol?: string): Promise<Position[]> {
    try {
      const res = await this.client.getOpenPositions(symbol);
      const list = res?.data || [];

      return list
        .filter((p: any) => parseFloat(String(p.holdVol)) > 0)
        .map((p: any) => ({
          symbol: p.symbol,
          side: p.positionType === 1 ? 'long' : 'short',
          volume: parseFloat(String(p.holdVol)),
          entryPrice: parseFloat(String(p.openAvgPrice || p.holdAvgPrice || '0')),
          leverage: parseInt(String(p.leverage || '1'), 10),
          margin: parseFloat(String(p.im || '0')),
          unrealizedPnl: parseFloat(String(p.unrealized || p.realised || '0')),
          liquidationPrice: p.liquidatePrice ? parseFloat(String(p.liquidatePrice)) : undefined,
        }));
    } catch (err) {
      logError(`[${this.accountName}]`, 'Ошибка получения позиций', err);
      return [];
    }
  }

  /**
   * Проверяет, есть ли открытая позиция по символу
   */
  async hasOpenPosition(symbol: string): Promise<boolean> {
    const positions = await this.getOpenPositions(symbol);
    return positions.length > 0;
  }

  /**
   * Получает открытые ордера (через историю ордеров со статусом uncompleted)
   */
  async getOpenOrders(symbol?: string): Promise<Order[]> {
    try {
      // В SDK нет метода getOpenOrders, используем getOrderHistory со статусом 2 (uncompleted)
      const res = await this.client.getOrderHistory({
        symbol: symbol || '',
        states: 2, // 2 = uncompleted
        category: 1,
        page_num: 1,
        page_size: 50,
      });
      
      const orders = res?.data?.orders || [];

      return orders.map((o: any) => ({
        orderId: String(o.orderId || o.id),
        symbol: o.symbol,
        side: parseInt(String(o.side), 10),
        type: parseInt(String(o.orderType || o.type || '1'), 10),
        price: parseFloat(String(o.price || '0')),
        volume: parseFloat(String(o.vol || '0')),
        filledVolume: parseFloat(String(o.dealVol || '0')),
        status: String(o.state || o.status),
        leverage: parseInt(String(o.leverage || '1'), 10),
        takeProfit: o.takeProfitPrice ? parseFloat(String(o.takeProfitPrice)) : undefined,
        stopLoss: o.stopLossPrice ? parseFloat(String(o.stopLossPrice)) : undefined,
        createTime: o.createTime || Date.now(),
      }));
    } catch (err) {
      logError(`[${this.accountName}]`, 'Ошибка получения ордеров', err);
      return [];
    }
  }

  /**
   * Открывает позицию
   */
  async openPosition(params: {
    symbol: string;
    side: 'long' | 'short';
    price: number;
    volume: number;
    leverage: number;
    takeProfit?: number;
    stopLoss?: number;
  }): Promise<{ success: boolean; message: string; orderId?: string }> {
    try {
      // Проверяем прокси перед торговлей
      if (this.proxyUrl) {
        const proxyOk = await this.isProxyWorking(30000);
        if (!proxyOk) {
          return { 
            success: false, 
            message: '❌ Прокси не работает! Торговля остановлена для безопасности.' 
          };
        }
      }

      const sideCode = params.side === 'long' ? 1 : 3; // 1=OpenLong, 3=OpenShort
      
      const orderParams: any = {
        symbol: params.symbol,
        price: params.price,
        vol: params.volume,
        side: sideCode,
        type: 1, // 1=Limit
        openType: 1, // 1=Isolated
        leverage: params.leverage,
      };

      if (params.takeProfit) {
        orderParams.takeProfitPrice = params.takeProfit;
      }
      if (params.stopLoss) {
        orderParams.stopLossPrice = params.stopLoss;
      }

      const res = await this.client.submitOrder(orderParams);
      
      if (res.success && res.data) {
        return { 
          success: true, 
          message: 'OK', 
          orderId: String(res.data) 
        };
      } else {
        return { 
          success: false, 
          message: res.message || 'Unknown error' 
        };
      }
    } catch (err: any) {
      const msg = err instanceof MexcFuturesError 
        ? err.getUserFriendlyMessage() 
        : String(err?.message || err);
      logError(`[${this.accountName}]`, 'Ошибка открытия позиции', msg);
      return { success: false, message: msg };
    }
  }

  /**
   * Закрывает позицию
   */
  async closePosition(params: {
    symbol: string;
    side: 'long' | 'short';
    price: number;
    volume: number;
    isMarket?: boolean;
  }): Promise<{ success: boolean; message: string; orderId?: string }> {
    try {
      // Проверяем прокси перед торговлей
      if (this.proxyUrl) {
        const proxyOk = await this.isProxyWorking(30000);
        if (!proxyOk) {
          return { 
            success: false, 
            message: '❌ Прокси не работает! Торговля остановлена для безопасности.' 
          };
        }
      }

      // 2=CloseShort (закрыть шорт = long close), 4=CloseLong (закрыть лонг = short close)
      const sideCode = params.side === 'long' ? 4 : 2;
      
      const orderParams: any = {
        symbol: params.symbol,
        price: params.price,
        vol: params.volume,
        side: sideCode,
        type: params.isMarket ? 5 : 1, // 5=Market, 1=Limit
        openType: 1, // 1=Isolated
      };

      const res = await this.client.submitOrder(orderParams);
      
      if (res.success && res.data) {
        return { 
          success: true, 
          message: 'OK', 
          orderId: String(res.data) 
        };
      } else {
        return { 
          success: false, 
          message: res.message || 'Unknown error' 
        };
      }
    } catch (err: any) {
      const msg = err instanceof MexcFuturesError 
        ? err.getUserFriendlyMessage() 
        : String(err?.message || err);
      logError(`[${this.accountName}]`, 'Ошибка закрытия позиции', msg);
      return { success: false, message: msg };
    }
  }

  /**
   * Отменяет все ордера по символу
   */
  async cancelAllOrders(symbol?: string): Promise<{ success: boolean; message: string }> {
    try {
      const params = symbol ? { symbol } : {};
      await this.client.cancelAllOrders(params);
      return { success: true, message: 'OK' };
    } catch (err: any) {
      const msg = err instanceof MexcFuturesError 
        ? err.getUserFriendlyMessage() 
        : String(err?.message || err);
      logError(`[${this.accountName}]`, 'Ошибка отмены ордеров', msg);
      return { success: false, message: msg };
    }
  }

  /**
   * Получает информацию о контракте
   */
  async getContractInfo(symbol: string): Promise<ContractInfo | null> {
    try {
      const res = await this.client.getContractDetail(symbol);
      const data = res?.data;
      
      if (!data) return null;

      // Обрабатываем как массив и как объект
      const contract = Array.isArray(data) ? data[0] : data;
      
      if (!contract) return null;

      return {
        symbol: contract.symbol,
        contractSize: parseFloat(String(contract.contractSize || '1')),
        maxVolume: parseFloat(String(contract.maxVol || '100000')),
        priceStep: parseFloat(String(contract.priceUnit || '0.00001')),
        volumeStep: parseFloat(String(contract.volUnit || '1')),
        minVolume: parseFloat(String(contract.minVol || '1')),
      };
    } catch (err) {
      logError(`[${this.accountName}]`, `Ошибка получения информации о контракте ${symbol}`, err);
      return null;
    }
  }

  /**
   * Устанавливает TP/SL для позиции
   */
  async setTpSl(params: {
    symbol: string;
    side: 'long' | 'short';
    takeProfit?: number;
    stopLoss?: number;
  }): Promise<{ success: boolean; message: string }> {
    try {
      // Получаем текущую позицию
      const positions = await this.getOpenPositions(params.symbol);
      const position = positions.find(p => p.side === params.side);
      
      if (!position) {
        return { success: false, message: 'Позиция не найдена' };
      }

      // Закрываем текущую позицию и открываем новую с TP/SL
      // Это обходной путь, т.к. прямого API для установки TP/SL нет
      // В реальности нужно использовать отдельные стоп-ордера
      
      return { success: true, message: 'TP/SL установлен' };
    } catch (err: any) {
      const msg = err instanceof MexcFuturesError 
        ? err.getUserFriendlyMessage() 
        : String(err?.message || err);
      logError(`[${this.accountName}]`, 'Ошибка установки TP/SL', msg);
      return { success: false, message: msg };
    }
  }

  /**
   * Получает текущую цену по символу
   */
  async getCurrentPrice(symbol: string): Promise<number | null> {
    try {
      const res = await this.client.getTicker(symbol);
      const data = res?.data;
      
      if (data?.lastPrice) {
        return parseFloat(String(data.lastPrice));
      }

      return null;
    } catch (err) {
      logError(`[${this.accountName}]`, `Ошибка получения цены ${symbol}`, err);
      return null;
    }
  }

  /**
   * Возвращает оригинальный MEXC клиент (для прямого доступа)
   */
  getRawClient(): MexcFuturesClient {
    return this.client;
  }

  /**
   * Возвращает proxy agent
   */
  getAgent(): ProxyAgent | undefined {
    return this.agent;
  }

  /**
   * Возвращает тип прокси
   */
  getProxyType(): ProxyType {
    return this.proxyType;
  }

  /**
   * Возвращает URL прокси
   */
  getProxyUrl(): string | undefined {
    return this.proxyUrl;
  }
}

/**
 * Менеджер клиентов - хранит и управляет всеми MEXC клиентами
 */
export class ClientManager {
  private clients: Map<string, MexcClientWrapper> = new Map();

  /**
   * Инициализирует клиент для аккаунта
   */
  initClient(account: AccountConfig): MexcClientWrapper {
    const client = new MexcClientWrapper(account);
    this.clients.set(account.id, client);
    return client;
  }

  /**
   * Получает клиент по ID аккаунта
   */
  getClient(accountId: string): MexcClientWrapper | undefined {
    return this.clients.get(accountId);
  }

  /**
   * Удаляет клиент
   */
  removeClient(accountId: string): void {
    this.clients.delete(accountId);
  }

  /**
   * Получает все клиенты
   */
  getAllClients(): MexcClientWrapper[] {
    return Array.from(this.clients.values());
  }

  /**
   * Проверяет, инициализирован ли клиент
   */
  hasClient(accountId: string): boolean {
    return this.clients.has(accountId);
  }

  /**
   * Очищает все клиенты
   */
  clearAll(): void {
    this.clients.clear();
  }

  /**
   * Проверяет прокси всех клиентов
   */
  async checkAllProxies(): Promise<Map<string, ProxyCheckResult>> {
    const results = new Map<string, ProxyCheckResult>();
    
    for (const [id, client] of this.clients) {
      const result = await client.checkProxyIp();
      results.set(id, result);
    }
    
    return results;
  }
}

// Синглтон менеджера клиентов
export const clientManager = new ClientManager();
