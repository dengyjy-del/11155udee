// src/utils/helpers.ts

/**
 * Логирование с timestamp
 */
export function log(prefix: string, message: string, ...args: any[]): void {
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] ${prefix}`, message, ...args);
}

/**
 * Логирование ошибок
 */
export function logError(prefix: string, message: string, error?: any): void {
  const timestamp = new Date().toISOString();
  console.error(`[${timestamp}] ${prefix} ❌`, message, error);
}

/**
 * Задержка выполнения
 */
export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Случайная задержка в диапазоне
 */
export function randomDelay(minMs: number, maxMs: number): number {
  return Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
}

/**
 * Случайное плечо в диапазоне
 */
export function randomLeverage(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

/**
 * Применяет случайное отклонение цены
 * LONG: увеличивает цену (0 до +percent)
 * SHORT: уменьшает цену (0 до -percent)
 */
export function applyPriceDeviation(
  price: number, 
  percent: number, 
  side: 'long' | 'short'
): number {
  const deviation = Math.random() * percent / 100;
  
  if (side === 'long') {
    return price * (1 + deviation);
  } else {
    return price * (1 - deviation);
  }
}

/**
 * Округляет число до заданного шага
 */
export function roundToStep(value: number, step: number): number {
  if (step <= 0) return value;
  return Math.round(value / step) * step;
}

/**
 * Форматирует USD значение
 */
export function formatUsd(value: number): string {
  if (Math.abs(value) >= 1000) {
    return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return `$${value.toFixed(2)}`;
}

/**
 * Форматирует процент
 */
export function formatPercent(value: number): string {
  const sign = value >= 0 ? '+' : '';
  return `${sign}${value.toFixed(2)}%`;
}

/**
 * Проверяет, является ли строка валидным числом
 */
export function isValidNumber(str: string): boolean {
  const num = parseFloat(str);
  return !isNaN(num) && isFinite(num);
}

/**
 * Парсит цену из текста (например "Price MEXC $0.00952")
 */
export function parsePriceFromText(text: string, prefix: string = 'Price MEXC'): number | null {
  const regex = new RegExp(`${prefix}\\s*\\$?\\s*([0-9]*\\.?[0-9]+)`, 'i');
  const match = text.match(regex);
  if (!match) return null;
  
  const price = parseFloat(match[1]);
  return isNaN(price) ? null : price;
}

/**
 * Получает шаг цены из текста
 */
export function priceStepFromText(text: string, fallback: number = 0.00001): number {
  const match = text.match(/Price\s*MEXC\s*\$?\s*([0-9]*\.?[0-9]+)/i);
  if (!match) return fallback;
  
  const numStr = match[1].trim();
  const dotIdx = numStr.indexOf('.');
  if (dotIdx === -1) return 1;
  
  const decimals = numStr.length - dotIdx - 1;
  if (decimals <= 0 || decimals > 10) return fallback;
  
  return Math.pow(10, -decimals);
}

/**
 * Получает шаг цены из строки числа
 */
export function priceStepFromString(numStr: string, fallback: number = 0.00001): number {
  const dotIdx = numStr.indexOf('.');
  if (dotIdx === -1) return 1;
  
  const decimals = numStr.length - dotIdx - 1;
  if (decimals <= 0 || decimals > 10) return fallback;
  
  return Math.pow(10, -decimals);
}

/**
 * Определяет сторону сделки (short/long) из сигнала
 */
export function getSideFromSignal(signal: any): 'long' | 'short' {
  if (signal?.isShort === true || signal?.short === true) return 'short';
  if (signal?.isLong === true || signal?.long === true) return 'long';
  
  if (typeof signal?.direction === 'string') {
    const dir = signal.direction.toUpperCase();
    if (dir.includes('SHORT')) return 'short';
    if (dir.includes('LONG')) return 'long';
  }
  
  if (typeof signal?.side === 'string') {
    const side = signal.side.toUpperCase();
    if (side.includes('SHORT')) return 'short';
    if (side.includes('LONG')) return 'long';
  }
  
  // По умолчанию short (как в оригинальном боте)
  return 'short';
}

/**
 * Конвертирует строку side в числовой код MEXC
 * 1 = Open Long
 * 2 = Close Short  
 * 3 = Open Short
 * 4 = Close Long
 */
export function sideToMexcCode(side: 'long' | 'short', action: 'open' | 'close'): number {
  if (side === 'long') {
    return action === 'open' ? 1 : 4;
  } else {
    return action === 'open' ? 3 : 2;
  }
}

/**
 * Конвертирует числовой код MEXC в строку
 */
export function mexcCodeToSide(code: number): { side: 'long' | 'short'; action: 'open' | 'close' } {
  switch (code) {
    case 1: return { side: 'long', action: 'open' };
    case 2: return { side: 'short', action: 'close' };
    case 3: return { side: 'short', action: 'open' };
    case 4: return { side: 'long', action: 'close' };
    default: return { side: 'long', action: 'open' };
  }
}

/**
 * Экранирует специальные символы Markdown для Telegram
 * Используется для MarkdownV2, но также помогает с обычным Markdown
 */
export function escapeMarkdown(text: string): string {
  // Для обычного Markdown экранируем только критичные символы
  return text
    .replace(/_/g, '\\_')
    .replace(/\*/g, '\\*')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/`/g, '\\`');
}

/**
 * Безопасное форматирование для Telegram Markdown
 * Заменяет проблемные символы на безопасные альтернативы
 */
export function safeMarkdown(text: string): string {
  return text
    .replace(/_/g, '-')  // Подчёркивание -> дефис
    .replace(/\*/g, '')  // Убираем звёздочки внутри текста
    .replace(/`/g, "'"); // Обратные кавычки -> обычные
}

/**
 * Форматирует время в читаемый вид
 */
export function formatTime(date: Date | number): string {
  const d = typeof date === 'number' ? new Date(date) : date;
  return d.toLocaleTimeString('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/**
 * Форматирует дату и время
 */
export function formatDateTime(date: Date | number): string {
  const d = typeof date === 'number' ? new Date(date) : date;
  return d.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Проверяет валидность authToken
 */
export function isValidAuthToken(token: string): boolean {
  if (!token || token.length < 10) return false;
  // Токен должен начинаться с WEB
  return token.startsWith('WEB') || token.length > 50;
}

/**
 * Проверяет валидность URL прокси
 */
export function isValidProxyUrl(url: string): boolean {
  if (!url) return false;
  
  // Поддерживаем http, https, socks5
  const validPrefixes = ['http://', 'https://', 'socks5://', 'socks://'];
  const hasValidPrefix = validPrefixes.some(prefix => url.toLowerCase().startsWith(prefix));
  
  if (!hasValidPrefix) return false;
  
  // Проверяем наличие хоста и порта
  try {
    const urlObj = new URL(url);
    return !!urlObj.hostname && !!urlObj.port;
  } catch {
    // Для socks URL может не парситься стандартным парсером
    // Проверяем вручную
    const match = url.match(/^(socks5?|https?):\/\/([^:]+):(\d+)/);
    return !!match;
  }
}

/**
 * Форматирует латентность в читаемый вид
 */
export function formatLatency(ms: number): string {
  if (ms < 1000) {
    return `${ms}ms`;
  }
  return `${(ms / 1000).toFixed(2)}s`;
}

/**
 * Создаёт уникальный ID на основе timestamp
 */
export function generateTimestampId(): string {
  return `${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}
