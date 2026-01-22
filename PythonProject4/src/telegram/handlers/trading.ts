// src/telegram/handlers/trading.ts

import { Context } from 'telegraf';
import { configStorage } from '../../config/storage';
import { clientManager } from '../../mexc/client';
import { copyTradingEngine } from '../../mexc/copyTrader';
import { PendingTpSlContext, TradeResult } from '../../config/types';
import * as keyboards from '../keyboards';
import { 
  formatUsd, 
  formatPercent, 
  roundToStep, 
  priceStepFromString,
  isValidNumber,
  safeMarkdown,
  sleep,
  randomDelay,
  applyPriceDeviation,
  randomLeverage,
  log,
  logError
} from '../../utils/helpers';
import { getSession, resetSession } from './accounts';

// Хранилище контекстов для TP/SL
const pendingTpSl: Map<number, PendingTpSlContext> = new Map();

/**
 * Обрабатывает команду открытия позиции
 * /s или /l TICKER PRICE POSITION_USD LEVERAGE
 * Пример: /s btc 95000 100 20
 */
export async function handleOpenPositionCommand(
  ctx: Context,
  side: 'long' | 'short',
  args: string[]
): Promise<void> {
  const signalReceivedAt = Date.now();
  
  if (args.length < 4) {
    const cmd = side === 'short' ? '/s' : '/l';
    await ctx.reply(
      `❌ *Неверный формат команды*\n\n` +
      `Использование: \`${cmd} TICKER PRICE POSITION_USD LEVERAGE\`\n\n` +
      `Примеры:\n` +
      `• \`${cmd} btc 95000 100 20\` — ${side === 'short' ? 'шорт' : 'лонг'} BTC по 95000, позиция 100 USD, плечо 20x\n` +
      `• \`${cmd} eth 3500 50 10\` — ${side === 'short' ? 'шорт' : 'лонг'} ETH по 3500, позиция 50 USD, плечо 10x`,
      { parse_mode: 'Markdown' }
    );
    return;
  }

  const ticker = args[0].toUpperCase();
  const priceStr = args[1];
  const positionUsdStr = args[2];
  const leverageStr = args[3];

  // Валидация
  if (!isValidNumber(priceStr)) {
    await ctx.reply('❌ Некорректная цена');
    return;
  }
  if (!isValidNumber(positionUsdStr)) {
    await ctx.reply('❌ Некорректный размер позиции');
    return;
  }
  if (!isValidNumber(leverageStr)) {
    await ctx.reply('❌ Некорректное плечо');
    return;
  }

  const price = parseFloat(priceStr);
  const positionUsd = parseFloat(positionUsdStr);
  const leverage = parseInt(leverageStr, 10);

  if (price <= 0 || positionUsd <= 0 || leverage < 1 || leverage > 200) {
    await ctx.reply('❌ Недопустимые значения параметров');
    return;
  }

  const symbol = `${ticker}_USDT`;
  const sideEmoji = side === 'long' ? '🟢' : '🔴';
  const sideText = side === 'long' ? 'LONG' : 'SHORT';
  const priceStep = priceStepFromString(priceStr);

  // Отправляем начальное сообщение
  const startMsg = await ctx.reply(
    `${sideEmoji} *${sideText} ${ticker}*\n\n` +
    `📊 Пара: ${symbol}\n` +
    `💵 Цена: ${formatUsd(price)}\n` +
    `📦 Позиция: ${formatUsd(positionUsd)}\n` +
    `⚡ Плечо: ${leverage}x\n\n` +
    `⏳ Открытие на всех аккаунтах...`,
    { parse_mode: 'Markdown' }
  );

  const accounts = configStorage.getEnabledAccounts();
  const settings = configStorage.getSettings();
  const results: TradeResult[] = [];

  // Получаем информацию о контракте
  const firstClient = accounts.length > 0 ? clientManager.getClient(accounts[0].id) : null;
  const contractInfo = firstClient ? await firstClient.getContractInfo(symbol) : null;
  const contractSize = contractInfo?.contractSize || 1;

  for (let i = 0; i < accounts.length; i++) {
    const account = accounts[i];
    const client = clientManager.getClient(account.id);
    
    if (!client) {
      results.push({
        accountId: account.id,
        accountName: account.name,
        success: false,
        message: 'Клиент не инициализирован',
      });
      continue;
    }

    // Задержка между аккаунтами (кроме первого)
    if (i > 0) {
      const delay = randomDelay(settings.delayMinMs, settings.delayMaxMs);
      await sleep(delay);
    }

    try {
      // Вычисляем параметры с защитой от мультиаккаунтинга
      let entryPrice = price;
      let accountLeverage = leverage;

      if (!account.isMaster) {
        // Применяем отклонение цены
        entryPrice = applyPriceDeviation(price, settings.priceDeviationPercent, side);
        
        // Случайное плечо
        const levMin = Math.max(1, leverage - settings.leverageSpread);
        const levMax = leverage;
        accountLeverage = randomLeverage(levMin, levMax);
      }

      // Вычисляем объём
      let accountPositionUsd = Math.min(positionUsd, account.maxPositionUsd);
      const volume = Math.max(1, Math.floor(accountPositionUsd / (entryPrice * contractSize)));

      const orderStartTime = Date.now();
      const result = await client.openPosition({
        symbol,
        side,
        price: roundToStep(entryPrice, priceStep),
        volume,
        leverage: accountLeverage,
      });

      const latencyMs = Date.now() - orderStartTime;
      const totalLatencyMs = Date.now() - signalReceivedAt;

      results.push({
        accountId: account.id,
        accountName: account.name,
        success: result.success,
        message: result.message || 'OK',
        orderId: result.orderId,
        executedPrice: entryPrice,
        executedVolume: volume,
        leverage: accountLeverage,
        latencyMs: totalLatencyMs,
      });

    } catch (err: any) {
      results.push({
        accountId: account.id,
        accountName: account.name,
        success: false,
        message: err?.message || String(err),
      });
    }
  }

  // Формируем отчёт
  const totalTime = Date.now() - signalReceivedAt;
  const successCount = results.filter(r => r.success).length;

  let reportText = `${sideEmoji} *${sideText} ${ticker}*\n\n`;
  reportText += `⏱ Общее время: ${totalTime}ms\n`;
  reportText += `✅ Успешно: ${successCount}/${results.length}\n\n`;

  for (const r of results) {
    const emoji = r.success ? '✅' : '❌';
    const accountName = safeMarkdown(r.accountName);
    
    if (r.success) {
      reportText += `${emoji} *${accountName}*\n`;
      reportText += `   💵 ${r.executedPrice?.toFixed(6)} | ⚡${r.leverage}x | ⏱${r.latencyMs}ms\n`;
    } else {
      const errorMsg = safeMarkdown(r.message.substring(0, 50));
      reportText += `${emoji} *${accountName}*: ${errorMsg}\n`;
    }
  }

  try {
    await ctx.telegram.editMessageText(
      ctx.chat!.id,
      startMsg.message_id,
      undefined,
      reportText,
      {
        parse_mode: 'Markdown',
        reply_markup: successCount > 0 
          ? keyboards.positionOpenedKeyboard(symbol, side).reply_markup 
          : undefined,
      }
    );
  } catch (err) {
    // Если не удалось отредактировать, отправляем новое
    await ctx.reply(reportText, {
      parse_mode: 'Markdown',
      reply_markup: successCount > 0 
        ? keyboards.positionOpenedKeyboard(symbol, side).reply_markup 
        : undefined,
    });
  }
}

/**
 * Обрабатывает команду закрытия позиции
 * /cl TICKER [PRICE]
 */
export async function handleClosePositionCommand(ctx: Context, args: string[]): Promise<void> {
  const signalReceivedAt = Date.now();
  
  if (args.length < 1) {
    await ctx.reply(
      '❌ *Неверный формат*\n\n' +
      'Использование: `/cl TICKER [PRICE]`\n\n' +
      'Примеры:\n' +
      '• `/cl btc` — закрыть BTC по рынку\n' +
      '• `/cl btc 96000` — закрыть BTC по цене 96000',
      { parse_mode: 'Markdown' }
    );
    return;
  }

  const ticker = args[0].toUpperCase();
  const priceArg = args[1];
  const price = priceArg ? parseFloat(priceArg) : undefined;
  const symbol = `${ticker}_USDT`;

  if (priceArg && (isNaN(price!) || price! <= 0)) {
    await ctx.reply('❌ Некорректная цена');
    return;
  }

  const startMsg = await ctx.reply(
    `❌ *Закрытие позиции*\n\n` +
    `📊 Пара: ${symbol}\n` +
    `💵 Цена: ${price ? formatUsd(price) : 'по рынку'}\n\n` +
    `⏳ Закрытие на всех аккаунтах...`,
    { parse_mode: 'Markdown' }
  );

  const accounts = configStorage.getEnabledAccounts();
  const settings = configStorage.getSettings();
  const results: TradeResult[] = [];

  for (let i = 0; i < accounts.length; i++) {
    const account = accounts[i];
    const client = clientManager.getClient(account.id);
    
    if (!client) {
      results.push({
        accountId: account.id,
        accountName: account.name,
        success: false,
        message: 'Клиент не инициализирован',
      });
      continue;
    }

    // Задержка между аккаунтами
    if (i > 0) {
      const delay = randomDelay(settings.delayMinMs, settings.delayMaxMs);
      await sleep(delay);
    }

    try {
      // Получаем позицию
      const positions = await client.getOpenPositions(symbol);
      const position = positions[0];
      
      if (!position) {
        results.push({
          accountId: account.id,
          accountName: account.name,
          success: false,
          message: 'Нет позиции',
        });
        continue;
      }

      // Определяем цену закрытия
      let closePrice = price;
      if (!closePrice) {
        closePrice = await client.getCurrentPrice(symbol) || position.entryPrice;
      }

      const orderStartTime = Date.now();
      const result = await client.closePosition({
        symbol,
        side: position.side,
        price: closePrice,
        volume: position.volume,
        isMarket: !price,
      });

      const totalLatencyMs = Date.now() - signalReceivedAt;

      results.push({
        accountId: account.id,
        accountName: account.name,
        success: result.success,
        message: result.message || 'OK',
        orderId: result.orderId,
        latencyMs: totalLatencyMs,
      });

    } catch (err: any) {
      results.push({
        accountId: account.id,
        accountName: account.name,
        success: false,
        message: err?.message || String(err),
      });
    }
  }

  // Формируем отчёт
  const totalTime = Date.now() - signalReceivedAt;
  const successCount = results.filter(r => r.success).length;

  let reportText = `❌ *Закрытие ${ticker}*\n\n`;
  reportText += `⏱ Общее время: ${totalTime}ms\n`;
  reportText += `✅ Закрыто: ${successCount}/${results.length}\n\n`;

  for (const r of results) {
    const emoji = r.success ? '✅' : '❌';
    const accountName = safeMarkdown(r.accountName);
    
    if (r.success) {
      reportText += `${emoji} *${accountName}* | ⏱${r.latencyMs}ms\n`;
    } else {
      const errorMsg = safeMarkdown(r.message.substring(0, 50));
      reportText += `${emoji} *${accountName}*: ${errorMsg}\n`;
    }
  }

  try {
    await ctx.telegram.editMessageText(
      ctx.chat!.id,
      startMsg.message_id,
      undefined,
      reportText,
      { parse_mode: 'Markdown' }
    );
  } catch {
    await ctx.reply(reportText, { parse_mode: 'Markdown' });
  }
}

/**
 * Показывает меню установки TP/SL
 */
export async function showTpSlMenu(ctx: Context, symbol: string, side: string): Promise<void> {
  await ctx.editMessageText(
    `🎯 *Установка TP/SL*\n\n` +
    `📊 Пара: ${symbol}\n` +
    `📍 Сторона: ${side.toUpperCase()}\n\n` +
    `Выберите, что хотите установить:`,
    {
      parse_mode: 'Markdown',
      reply_markup: keyboards.tpSlSelectionKeyboard(symbol, side).reply_markup,
    }
  );
}

/**
 * Начинает ввод TP
 */
export async function startTpInput(ctx: Context, symbol: string, side: string): Promise<void> {
  const userId = ctx.from?.id;
  if (!userId) return;

  const session = getSession(userId);
  session.state = 'waiting_tp_price';
  session.data = { symbol, side };

  await ctx.editMessageText(
    `🎯 *Установка Take Profit*\n\n` +
    `📊 Пара: ${symbol}\n` +
    `📍 Сторона: ${side.toUpperCase()}\n\n` +
    `Введите цену TP или "нет" чтобы пропустить:`,
    {
      parse_mode: 'Markdown',
      reply_markup: keyboards.cancelKeyboard(`set_tpsl_${symbol}_${side}`).reply_markup,
    }
  );
}

/**
 * Начинает ввод SL
 */
export async function startSlInput(ctx: Context, symbol: string, side: string): Promise<void> {
  const userId = ctx.from?.id;
  if (!userId) return;

  const session = getSession(userId);
  session.state = 'waiting_sl_price';
  session.data = { symbol, side };

  await ctx.editMessageText(
    `🛑 *Установка Stop Loss*\n\n` +
    `📊 Пара: ${symbol}\n` +
    `📍 Сторона: ${side.toUpperCase()}\n\n` +
    `Введите цену SL или "нет" чтобы пропустить:`,
    {
      parse_mode: 'Markdown',
      reply_markup: keyboards.cancelKeyboard(`set_tpsl_${symbol}_${side}`).reply_markup,
    }
  );
}

/**
 * Начинает ввод обоих TP и SL
 */
export async function startBothTpSlInput(ctx: Context, symbol: string, side: string): Promise<void> {
  const userId = ctx.from?.id;
  if (!userId) return;

  const session = getSession(userId);
  session.state = 'waiting_tp_price';
  session.data = { symbol, side, inputBoth: true };

  await ctx.editMessageText(
    `🎯 *Установка TP и SL*\n\n` +
    `📊 Пара: ${symbol}\n` +
    `📍 Сторона: ${side.toUpperCase()}\n\n` +
    `Сначала введите цену *Take Profit* или "нет":`,
    {
      parse_mode: 'Markdown',
      reply_markup: keyboards.cancelKeyboard(`set_tpsl_${symbol}_${side}`).reply_markup,
    }
  );
}

/**
 * Обрабатывает ввод цены TP/SL
 */
export async function handleTpSlInput(ctx: Context, text: string): Promise<boolean> {
  const userId = ctx.from?.id;
  if (!userId) return false;

  const session = getSession(userId);
  const { symbol, side, inputBoth, tp } = session.data;

  if (!symbol || !side) return false;

  const input = text.trim().toLowerCase();
  const isSkip = ['нет', 'no', '-', 'skip'].includes(input);

  if (session.state === 'waiting_tp_price') {
    if (!isSkip) {
      const price = parseFloat(text);
      if (isNaN(price) || price <= 0) {
        await ctx.reply('❌ Некорректная цена. Введите число или "нет":');
        return true;
      }
      session.data.tp = price;
    }

    if (inputBoth) {
      // Переходим к вводу SL
      session.state = 'waiting_sl_price';
      await ctx.reply(
        `Теперь введите цену *Stop Loss* или "нет":`,
        { parse_mode: 'Markdown' }
      );
      return true;
    } else {
      // Устанавливаем только TP
      return await applyTpSl(ctx, symbol, side as 'long' | 'short', session.data.tp, undefined);
    }
  }

  if (session.state === 'waiting_sl_price') {
    let sl: number | undefined;
    if (!isSkip) {
      sl = parseFloat(text);
      if (isNaN(sl) || sl <= 0) {
        await ctx.reply('❌ Некорректная цена. Введите число или "нет":');
        return true;
      }
    }

    return await applyTpSl(ctx, symbol, side as 'long' | 'short', session.data.tp, sl);
  }

  return false;
}

/**
 * Применяет TP/SL ко всем аккаунтам
 */
async function applyTpSl(
  ctx: Context, 
  symbol: string, 
  side: 'long' | 'short',
  tp?: number, 
  sl?: number
): Promise<boolean> {
  const userId = ctx.from?.id;
  if (userId) {
    resetSession(userId);
  }

  if (!tp && !sl) {
    await ctx.reply('⚠️ Ни TP, ни SL не установлены');
    return true;
  }

  await ctx.reply(`⏳ Установка TP/SL на всех аккаунтах...`);

  const accounts = configStorage.getEnabledAccounts();
  const results: TradeResult[] = [];

  for (const account of accounts) {
    const client = clientManager.getClient(account.id);
    if (!client) {
      results.push({
        accountId: account.id,
        accountName: account.name,
        success: false,
        message: 'Клиент не инициализирован',
      });
      continue;
    }

    const result = await client.setTpSl({
      symbol,
      side,
      takeProfit: tp,
      stopLoss: sl,
    });

    results.push({
      accountId: account.id,
      accountName: account.name,
      success: result.success,
      message: result.message,
    });
  }

  const successCount = results.filter(r => r.success).length;
  let reportText = `🎯 *TP/SL установлен*\n\n`;
  reportText += `📊 Пара: ${symbol}\n`;
  if (tp) reportText += `✅ TP: ${formatUsd(tp)}\n`;
  if (sl) reportText += `🛑 SL: ${formatUsd(sl)}\n`;
  reportText += `\n✅ Успешно: ${successCount}/${results.length}\n\n`;

  for (const r of results) {
    const emoji = r.success ? '✅' : '❌';
    const accountName = safeMarkdown(r.accountName);
    reportText += `${emoji} *${accountName}*: ${safeMarkdown(r.message)}\n`;
  }

  await ctx.reply(reportText, { parse_mode: 'Markdown' });
  return true;
}

/**
 * Показывает все открытые позиции
 */
export async function showAllPositions(ctx: Context): Promise<void> {
  const accounts = configStorage.getEnabledAccounts();
  
  let text = '📈 *Открытые позиции*\n\n';
  let hasPositions = false;

  for (const acc of accounts) {
    const client = clientManager.getClient(acc.id);
    if (!client) continue;

    const positions = await client.getOpenPositions();
    
    if (positions.length > 0) {
      hasPositions = true;
      const masterMark = acc.isMaster ? ' 👑' : '';
      const accountName = safeMarkdown(acc.name);
      text += `*${accountName}*${masterMark}\n`;
      
      for (const pos of positions) {
        const emoji = pos.side === 'long' ? '🟢' : '🔴';
        const pnlEmoji = pos.unrealizedPnl >= 0 ? '📈' : '📉';
        const symbolClean = safeMarkdown(pos.symbol);
        
        text += `${emoji} ${symbolClean}: ${pos.volume} @ ${formatUsd(pos.entryPrice)}\n`;
        text += `   ${pnlEmoji} PnL: ${formatUsd(pos.unrealizedPnl)} | ⚡${pos.leverage}x\n`;
      }
      text += '\n';
    }
  }

  if (!hasPositions) {
    text += '_Нет открытых позиций_';
  }

  const keyboard = hasPositions 
    ? keyboards.positionsListKeyboard()
    : keyboards.backKeyboard('menu_main');

  await ctx.editMessageText(text, {
    parse_mode: 'Markdown',
    reply_markup: keyboard.reply_markup,
  });
}

/**
 * Обрабатывает callback закрытия позиции
 */
export async function handleClosePositionCallback(ctx: Context, symbol: string): Promise<void> {
  const accounts = configStorage.getEnabledAccounts();
  const settings = configStorage.getSettings();
  const results: TradeResult[] = [];
  const signalReceivedAt = Date.now();

  await ctx.answerCbQuery('Закрытие позиции...');

  for (let i = 0; i < accounts.length; i++) {
    const acc = accounts[i];
    const client = clientManager.getClient(acc.id);
    if (!client) continue;

    if (i > 0) {
      const delay = randomDelay(settings.delayMinMs, settings.delayMaxMs);
      await sleep(delay);
    }

    const positions = await client.getOpenPositions(symbol);
    const pos = positions[0];
    
    if (!pos) {
      results.push({
        accountId: acc.id,
        accountName: acc.name,
        success: false,
        message: 'Нет позиции',
      });
      continue;
    }

    const currentPrice = await client.getCurrentPrice(symbol);
    if (!currentPrice) {
      results.push({
        accountId: acc.id,
        accountName: acc.name,
        success: false,
        message: 'Не удалось получить цену',
      });
      continue;
    }

    const result = await client.closePosition({
      symbol,
      side: pos.side,
      price: currentPrice,
      volume: pos.volume,
      isMarket: true,
    });

    const totalLatencyMs = Date.now() - signalReceivedAt;

    results.push({
      accountId: acc.id,
      accountName: acc.name,
      success: result.success,
      message: result.message,
      latencyMs: totalLatencyMs,
    });
  }

  const totalTime = Date.now() - signalReceivedAt;
  const successCount = results.filter(r => r.success).length;

  let text = `❌ *Закрытие ${symbol}*\n\n`;
  text += `⏱ Общее время: ${totalTime}ms\n`;
  text += `✅ Закрыто: ${successCount}/${results.length}\n\n`;

  for (const r of results) {
    const emoji = r.success ? '✅' : '❌';
    const accountName = safeMarkdown(r.accountName);
    
    if (r.success) {
      text += `${emoji} *${accountName}* | ⏱${r.latencyMs}ms\n`;
    } else {
      text += `${emoji} *${accountName}*: ${safeMarkdown(r.message)}\n`;
    }
  }

  await ctx.editMessageText(text, {
    parse_mode: 'Markdown',
    reply_markup: keyboards.backKeyboard('menu_positions').reply_markup,
  });
}

/**
 * Закрывает все позиции
 */
export async function closeAllPositions(ctx: Context): Promise<void> {
  await ctx.answerCbQuery('Закрытие всех позиций...');

  const accounts = configStorage.getEnabledAccounts();
  const settings = configStorage.getSettings();
  let totalClosed = 0;
  let totalErrors = 0;

  for (let i = 0; i < accounts.length; i++) {
    const acc = accounts[i];
    const client = clientManager.getClient(acc.id);
    if (!client) continue;

    if (i > 0) {
      const delay = randomDelay(settings.delayMinMs, settings.delayMaxMs);
      await sleep(delay);
    }

    const positions = await client.getOpenPositions();
    
    for (const pos of positions) {
      const currentPrice = await client.getCurrentPrice(pos.symbol);
      if (!currentPrice) continue;

      const result = await client.closePosition({
        symbol: pos.symbol,
        side: pos.side,
        price: currentPrice,
        volume: pos.volume,
        isMarket: true,
      });

      if (result.success) {
        totalClosed++;
      } else {
        totalErrors++;
      }
    }
  }

  await ctx.editMessageText(
    `❌ *Все позиции закрыты*\n\n` +
    `✅ Закрыто: ${totalClosed}\n` +
    `❌ Ошибок: ${totalErrors}`,
    {
      parse_mode: 'Markdown',
      reply_markup: keyboards.backKeyboard('menu_main').reply_markup,
    }
  );
}

/**
 * Показывает все ордера
 */
export async function showAllOrders(ctx: Context): Promise<void> {
  const accounts = configStorage.getEnabledAccounts();
  
  let text = '📋 *Открытые ордера*\n\n';
  let hasOrders = false;

  for (const acc of accounts) {
    const client = clientManager.getClient(acc.id);
    if (!client) continue;

    const orders = await client.getOpenOrders();
    
    if (orders.length > 0) {
      hasOrders = true;
      const masterMark = acc.isMaster ? ' 👑' : '';
      const accountName = safeMarkdown(acc.name);
      text += `*${accountName}*${masterMark}\n`;
      
      for (const ord of orders.slice(0, 5)) { // Показываем максимум 5 ордеров
        const sideText = ord.side === 1 || ord.side === 3 ? 'открытие' : 'закрытие';
        const dirText = ord.side === 1 || ord.side === 4 ? 'LONG' : 'SHORT';
        const symbolClean = safeMarkdown(ord.symbol);
        
        text += `• ${symbolClean}: ${dirText} ${sideText} @ ${formatUsd(ord.price)}\n`;
      }
      
      if (orders.length > 5) {
        text += `_...и ещё ${orders.length - 5} ордеров_\n`;
      }
      text += '\n';
    }
  }

  if (!hasOrders) {
    text += '_Нет открытых ордеров_';
  }

  await ctx.editMessageText(text, {
    parse_mode: 'Markdown',
    reply_markup: keyboards.backKeyboard('menu_main').reply_markup,
  });
}
