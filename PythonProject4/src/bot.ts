// src/bot.ts
// Главный файл бота MEXC Copy Trader

import { Telegraf, Context, Markup } from 'telegraf';
import * as dotenv from 'dotenv';
import { configStorage } from './config/storage';
import { clientManager } from './mexc/client';
import {
  mainMenuKeyboard,
  accountsMenuKeyboard,
  settingsMenuKeyboard,
  helpKeyboard,
  backKeyboard,
} from './telegram/keyboards';
import {
  getSession,
  resetSession,
  showAccountsList,
  showAccountDetails,
  startAddAccount,
  handleAccountInput,
  toggleAccountEnabled,
  setMasterAccount,
  showDeleteConfirmation,
  deleteAccount,
  showAccountBalance,
  showAccountPositions,
} from './telegram/handlers/accounts';
import {
  handleOpenPositionCommand,
  handleClosePositionCommand,
  showTpSlMenu,
  startTpInput,
  startSlInput,
  startBothTpSlInput,
  handleTpSlInput,
  showAllPositions,
  handleClosePositionCallback,
  closeAllPositions,
  showAllOrders,
} from './telegram/handlers/trading';
import {
  showSettingsMenu,
  showDelaysSettings,
  showPriceDeviationSettings,
  showLeverageSpreadSettings,
  showCopyModes,
  toggleCopyMode,
  showSignalsSettings,
  handleSettingsInput,
} from './telegram/handlers/settings';
import {
  processSignalText,
} from './telegram/handlers/signals';
import { formatUsd, log, logError } from './utils/helpers';

dotenv.config();

// ==============================
// ИНИЦИАЛИЗАЦИЯ
// ==============================

const config = configStorage.getConfig();

// Получаем токен из конфига или .env
const BOT_TOKEN = config.telegramBotToken || process.env.TELEGRAM_BOT_TOKEN;

// Получаем список разрешённых пользователей
// Можно указать несколько ID через запятую: TELEGRAM_USER_IDS=123456789,987654321
let AUTH_USER_IDS = configStorage.getTelegramUserIds();

// Если в конфиге пусто, пробуем загрузить из .env
if (AUTH_USER_IDS.length === 0) {
  const envIds = process.env.TELEGRAM_USER_IDS || process.env.TELEGRAM_USER_ID;
  if (envIds) {
    AUTH_USER_IDS = envIds.split(',').map(id => parseInt(id.trim(), 10)).filter(id => !isNaN(id));
    // Сохраняем в конфиг
    AUTH_USER_IDS.forEach(id => configStorage.addTelegramUserId(id));
  }
}

if (!BOT_TOKEN) {
  console.error('❌ TELEGRAM_BOT_TOKEN не задан! Укажите в .env или config.json');
  process.exit(1);
}

if (AUTH_USER_IDS.length === 0) {
  console.error('❌ TELEGRAM_USER_IDS не заданы! Укажите в .env (через запятую) или config.json');
  console.error('   Пример: TELEGRAM_USER_IDS=630046207,123456789');
  process.exit(1);
}

// Сохраняем токен в конфиг если был из .env
if (!config.telegramBotToken && process.env.TELEGRAM_BOT_TOKEN) {
  configStorage.setTelegramToken(process.env.TELEGRAM_BOT_TOKEN);
}

const bot = new Telegraf(BOT_TOKEN);

// ==============================
// MIDDLEWARE: ПРОВЕРКА АВТОРИЗАЦИИ
// ==============================

bot.use(async (ctx, next) => {
  const userId = ctx.from?.id;
  
  if (!userId || !configStorage.isUserAuthorized(userId)) {
    log('[Auth]', `⚠️ Неавторизованный доступ от user ${userId}`);
    return; // Игнорируем сообщения от неавторизованных пользователей
  }
  
  await next();
});

// ==============================
// КОМАНДА /start
// ==============================

bot.start(async (ctx) => {
  const accounts = configStorage.getAccounts();
  const settings = configStorage.getSettings();
  
  let statusText = '📊 *MEXC Copy Trader*\n\n';
  
  if (accounts.length === 0) {
    statusText += '⚠️ Нет добавленных аккаунтов.\n';
    statusText += 'Нажмите "Аккаунты" → "Добавить аккаунт"\n\n';
  } else {
    const enabled = accounts.filter(a => a.enabled).length;
    const master = accounts.find(a => a.isMaster);
    statusText += `✅ Аккаунтов: ${enabled}/${accounts.length}\n`;
    if (master) {
      statusText += `👑 Мастер: ${master.name}\n`;
    }
    statusText += '\n';
  }
  
  statusText += '*Настройки:*\n';
  statusText += `• Задержки: ${settings.delayMinMs}-${settings.delayMaxMs} мс\n`;
  statusText += `• Отклонение цены: ±${settings.priceDeviationPercent}%\n`;
  statusText += `• Разброс плеча: 0-${settings.leverageSpread}\n`;
  statusText += `• Сигналы: ${settings.signalsEnabled ? '✅' : '❌'}\n`;
  
  statusText += '\n*Команды:*\n';
  statusText += '`/s TICKER PRICE USD LEV` - шорт\n';
  statusText += '`/l TICKER PRICE USD LEV` - лонг\n';
  statusText += '`/cl TICKER [PRICE]` - закрыть\n';
  
  await ctx.reply(statusText, {
    parse_mode: 'Markdown',
    ...mainMenuKeyboard(),
  });
});

// ==============================
// КОМАНДА /help
// ==============================

bot.command('help', async (ctx) => {
  await showHelpText(ctx);
});

async function showHelpText(ctx: Context) {
  const helpText = `
📖 *MEXC Copy Trader - Справка*

*Команды торговли:*
\`/s TICKER PRICE USD LEVERAGE\` - открыть шорт
\`/l TICKER PRICE USD LEVERAGE\` - открыть лонг
\`/cl TICKER [PRICE]\` - закрыть позицию

*Примеры:*
\`/s BTC 42000 100 20\` - шорт BTC по 42000, на 100 USD, плечо 20x
\`/l ETH 2200 50 10\` - лонг ETH по 2200, на 50 USD, плечо 10x
\`/cl BTC\` - закрыть BTC по рынку
\`/cl BTC 43000\` - закрыть BTC по 43000

*Сигналы:*
Просто пересылайте сообщения с сигналами формата:
• DOUBLE LONG/SHORT #TICKER USDT
• Price DEX XX
• Price MEXC XX

*Align-сигналы:*
✅ #TICKER выровнен - автоматически закрывает позицию

*Защита от мультиаккаунтинга:*
• Случайные задержки между аккаунтами
• Разные цены входа (LONG: выше, SHORT: ниже)
• Разное плечо (случайное в диапазоне)
• Один и тот же размер позиции = разная маржа

*Настройки в меню:*
• Задержки - мин/макс задержка между аккаунтами
• Отклонение цены - процент разброса цены входа
• Разброс плеча - насколько плечо может отличаться
  `.trim();

  await ctx.reply(helpText, {
    parse_mode: 'Markdown',
    ...helpKeyboard(),
  });
}

// ==============================
// КОМАНДА /proxy - проверка всех прокси
// ==============================

bot.command('proxy', async (ctx) => {
  await ctx.reply('🔄 Проверка прокси всех аккаунтов...');
  
  const accounts = configStorage.getAccounts();
  let text = '🌐 *Статус прокси*\n\n';
  
  for (const account of accounts) {
    const client = clientManager.getClient(account.id);
    if (!client) {
      text += `❌ ${account.name}: клиент не инициализирован\n`;
      continue;
    }
    
    const proxyUrl = client.getProxyUrl();
    if (!proxyUrl) {
      text += `⚪ ${account.name}: без прокси\n`;
      continue;
    }
    
    const proxyType = client.getProxyType();
    const result = await client.checkProxyIp();
    
    if (result.success) {
      text += `✅ ${account.name} [${proxyType}]: ${result.ip} (${result.latencyMs}ms)\n`;
      configStorage.updateProxyStatus(account.id, result.ip || null, true);
    } else {
      text += `❌ ${account.name} [${proxyType}]: ${result.error}\n`;
      configStorage.updateProxyStatus(account.id, null, false);
    }
  }
  
  await ctx.reply(text, { parse_mode: 'Markdown' });
});

// ==============================
// КОМАНДЫ ТОРГОВЛИ
// ==============================

// /s - открыть шорт
bot.command('s', async (ctx) => {
  const text = ctx.message.text.trim();
  const args = text.split(/\s+/).slice(1);
  
  if (args.length < 4) {
    await ctx.reply(
      '❌ Формат: `/s TICKER PRICE USD LEVERAGE`\n' +
      'Пример: `/s BTC 42000 100 20`',
      { parse_mode: 'Markdown' }
    );
    return;
  }
  
  await handleOpenPositionCommand(ctx, 'short', args);
});

// /l - открыть лонг
bot.command('l', async (ctx) => {
  const text = ctx.message.text.trim();
  const args = text.split(/\s+/).slice(1);
  
  if (args.length < 4) {
    await ctx.reply(
      '❌ Формат: `/l TICKER PRICE USD LEVERAGE`\n' +
      'Пример: `/l ETH 2200 50 10`',
      { parse_mode: 'Markdown' }
    );
    return;
  }
  
  await handleOpenPositionCommand(ctx, 'long', args);
});

// /cl - закрыть позицию
bot.command('cl', async (ctx) => {
  const text = ctx.message.text.trim();
  const args = text.split(/\s+/).slice(1);
  
  if (args.length < 1) {
    await ctx.reply(
      '❌ Формат: `/cl TICKER [PRICE]`\n' +
      'Пример: `/cl BTC` (по рынку) или `/cl BTC 43000` (лимитом)',
      { parse_mode: 'Markdown' }
    );
    return;
  }
  
  await handleClosePositionCommand(ctx, args);
});

// ==============================
// CALLBACK QUERIES - ГЛАВНОЕ МЕНЮ
// ==============================

bot.action('menu_main', async (ctx) => {
  resetSession(ctx.from!.id);
  await ctx.editMessageText(
    '📊 *MEXC Copy Trader*\n\nВыберите действие:',
    {
      parse_mode: 'Markdown',
      ...mainMenuKeyboard(),
    }
  );
  await ctx.answerCbQuery();
});

bot.action('menu_accounts', async (ctx) => {
  await showAccountsList(ctx);
  await ctx.answerCbQuery();
});

bot.action('menu_settings', async (ctx) => {
  await showSettingsMenu(ctx);
  await ctx.answerCbQuery();
});

bot.action('menu_positions', async (ctx) => {
  await showAllPositions(ctx);
  await ctx.answerCbQuery();
});

bot.action('menu_orders', async (ctx) => {
  await showAllOrders(ctx);
  await ctx.answerCbQuery();
});

bot.action('menu_balance', async (ctx) => {
  await showAllBalances(ctx);
  await ctx.answerCbQuery();
});

bot.action('menu_stats', async (ctx) => {
  await showStats(ctx);
  await ctx.answerCbQuery();
});

bot.action('menu_help', async (ctx) => {
  await showHelpText(ctx);
  await ctx.answerCbQuery();
});

// ==============================
// CALLBACK QUERIES - АККАУНТЫ
// ==============================

bot.action(/^acc_view_(.+)$/, async (ctx) => {
  const accountId = ctx.match[1];
  await showAccountDetails(ctx, accountId);
  await ctx.answerCbQuery();
});

bot.action('acc_add', async (ctx) => {
  await startAddAccount(ctx);
  await ctx.answerCbQuery();
});

bot.action(/^acc_enable_(.+)$/, async (ctx) => {
  const accountId = ctx.match[1];
  await toggleAccountEnabled(ctx, accountId, true);
});

bot.action(/^acc_disable_(.+)$/, async (ctx) => {
  const accountId = ctx.match[1];
  await toggleAccountEnabled(ctx, accountId, false);
});

bot.action(/^acc_setmaster_(.+)$/, async (ctx) => {
  const accountId = ctx.match[1];
  await setMasterAccount(ctx, accountId);
});

bot.action(/^acc_delete_(.+)$/, async (ctx) => {
  const accountId = ctx.match[1];
  await showDeleteConfirmation(ctx, accountId);
  await ctx.answerCbQuery();
});

bot.action(/^acc_confirm_delete_(.+)$/, async (ctx) => {
  const accountId = ctx.match[1];
  await deleteAccount(ctx, accountId);
});

bot.action(/^acc_balance_(.+)$/, async (ctx) => {
  const accountId = ctx.match[1];
  await showAccountBalance(ctx, accountId);
});

bot.action(/^acc_positions_(.+)$/, async (ctx) => {
  const accountId = ctx.match[1];
  await showAccountPositions(ctx, accountId);
});

bot.action(/^acc_proxy_(.+)$/, async (ctx) => {
  const accountId = ctx.match[1];
  await showProxySettings(ctx, accountId);
  await ctx.answerCbQuery();
});

bot.action(/^acc_proxy_type_(.+)_(.+)$/, async (ctx) => {
  const accountId = ctx.match[1];
  const proxyType = ctx.match[2] as 'http' | 'socks5';
  
  configStorage.setAccountProxyType(accountId, proxyType);
  
  // Реинициализируем клиент с новым типом прокси
  const account = configStorage.getAccountById(accountId);
  if (account) {
    clientManager.removeClient(accountId);
    clientManager.initClient(account);
  }
  
  await showProxySettings(ctx, accountId);
  await ctx.answerCbQuery(`✅ Тип прокси: ${proxyType.toUpperCase()}`);
});

bot.action(/^acc_proxy_check_(.+)$/, async (ctx) => {
  const accountId = ctx.match[1];
  await ctx.answerCbQuery('🔄 Проверка прокси...');
  
  const client = clientManager.getClient(accountId);
  if (!client) {
    await ctx.reply('❌ Клиент не инициализирован');
    return;
  }
  
  const result = await client.checkProxyIp();
  
  if (result.success) {
    configStorage.updateProxyStatus(accountId, result.ip || null, true);
    await ctx.reply(`✅ Прокси работает!\nIP: ${result.ip}\nЗадержка: ${result.latencyMs}ms`);
  } else {
    configStorage.updateProxyStatus(accountId, null, false);
    await ctx.reply(`❌ Прокси не работает!\nОшибка: ${result.error}`);
  }
});

// ==============================
// CALLBACK QUERIES - НАСТРОЙКИ
// ==============================

bot.action('settings_delays', async (ctx) => {
  await showDelaysSettings(ctx);
  await ctx.answerCbQuery();
});

bot.action('settings_price_deviation', async (ctx) => {
  await showPriceDeviationSettings(ctx);
  await ctx.answerCbQuery();
});

bot.action('settings_leverage_spread', async (ctx) => {
  await showLeverageSpreadSettings(ctx);
  await ctx.answerCbQuery();
});

bot.action('settings_copy_modes', async (ctx) => {
  await showCopyModes(ctx);
  await ctx.answerCbQuery();
});

bot.action(/^toggle_copy_(.+)$/, async (ctx) => {
  const mode = ctx.match[1];
  await toggleCopyMode(ctx, mode);
});

bot.action('settings_signals', async (ctx) => {
  await showSignalsSettings(ctx);
  await ctx.answerCbQuery();
});

// Быстрые настройки задержек
bot.action(/^set_delay_min_(.+)$/, async (ctx) => {
  const value = parseInt(ctx.match[1], 10);
  configStorage.updateSettings({ delayMinMs: value });
  await showDelaysSettings(ctx);
  await ctx.answerCbQuery(`✅ Мин. задержка: ${value}ms`);
});

bot.action(/^set_delay_max_(.+)$/, async (ctx) => {
  const value = parseInt(ctx.match[1], 10);
  configStorage.updateSettings({ delayMaxMs: value });
  await showDelaysSettings(ctx);
  await ctx.answerCbQuery(`✅ Макс. задержка: ${value}ms`);
});

bot.action(/^set_price_dev_(.+)$/, async (ctx) => {
  const value = parseFloat(ctx.match[1]);
  configStorage.updateSettings({ priceDeviationPercent: value });
  await showPriceDeviationSettings(ctx);
  await ctx.answerCbQuery(`✅ Отклонение: ${value}%`);
});

bot.action(/^set_lev_spread_(.+)$/, async (ctx) => {
  const value = parseInt(ctx.match[1], 10);
  configStorage.updateSettings({ leverageSpread: value });
  await showLeverageSpreadSettings(ctx);
  await ctx.answerCbQuery(`✅ Разброс плеча: ${value}`);
});

// ==============================
// CALLBACK QUERIES - ТОРГОВЛЯ
// ==============================

// TP/SL меню
bot.action(/^set_tpsl_(.+)_(.+)$/, async (ctx) => {
  const symbol = ctx.match[1];
  const side = ctx.match[2];
  await showTpSlMenu(ctx, symbol, side);
  await ctx.answerCbQuery();
});

bot.action(/^input_tp_(.+)_(.+)$/, async (ctx) => {
  const symbol = ctx.match[1];
  const side = ctx.match[2];
  await startTpInput(ctx, symbol, side);
  await ctx.answerCbQuery();
});

bot.action(/^input_sl_(.+)_(.+)$/, async (ctx) => {
  const symbol = ctx.match[1];
  const side = ctx.match[2];
  await startSlInput(ctx, symbol, side);
  await ctx.answerCbQuery();
});

bot.action(/^input_both_(.+)_(.+)$/, async (ctx) => {
  const symbol = ctx.match[1];
  const side = ctx.match[2];
  await startBothTpSlInput(ctx, symbol, side);
  await ctx.answerCbQuery();
});

// Закрытие позиций
bot.action(/^close_pos_(.+)$/, async (ctx) => {
  const symbol = ctx.match[1];
  await handleClosePositionCallback(ctx, symbol);
  await ctx.answerCbQuery();
});

bot.action('close_all_positions', async (ctx) => {
  await closeAllPositions(ctx);
  await ctx.answerCbQuery();
});

// Управление позицией
bot.action(/^pos_manage_(.+)_(.+)$/, async (ctx) => {
  const symbol = ctx.match[1];
  const side = ctx.match[2];
  await showTpSlMenu(ctx, symbol, side);
  await ctx.answerCbQuery();
});

// ==============================
// CALLBACK QUERIES - ПОМОЩЬ
// ==============================

bot.action('help_commands', async (ctx) => {
  const text = `
📖 *Команды*

*Открытие позиций:*
\`/s TICKER PRICE USD LEVERAGE\`
Открыть шорт позицию

\`/l TICKER PRICE USD LEVERAGE\`
Открыть лонг позицию

*Закрытие позиций:*
\`/cl TICKER\`
Закрыть по рынку

\`/cl TICKER PRICE\`
Закрыть лимитным ордером

*Проверка прокси:*
\`/proxy\`
Проверить все прокси

*Параметры:*
• TICKER - символ монеты (BTC, ETH, и т.д.)
• PRICE - цена входа/выхода
• USD - размер позиции в долларах
• LEVERAGE - плечо (1-125)
  `.trim();

  await ctx.editMessageText(text, {
    parse_mode: 'Markdown',
    ...helpKeyboard(),
  });
  await ctx.answerCbQuery();
});

bot.action('help_setup', async (ctx) => {
  const text = `
🔧 *Настройка бота*

*1. Добавьте аккаунты:*
• Меню → Аккаунты → Добавить
• Введите имя, authToken, прокси (опционально)
• Выберите тип прокси (HTTP или SOCKS5)
• Установите лимиты позиции и плеча

*2. Настройте защиту:*
• Задержки между аккаунтами
• Отклонение цены входа
• Разброс плеча

*3. Получите authToken:*
• Откройте MEXC Futures в браузере
• DevTools (F12) → Application → Cookies
• Скопируйте значение \`u_token\`

*4. Прокси (рекомендуется):*
HTTP: \`http://user:pass@ip:port\`
SOCKS5: \`socks5://user:pass@ip:port\`

*5. Добавление пользователей:*
В .env файле через запятую:
\`TELEGRAM_USER_IDS=123456789,987654321\`
  `.trim();

  await ctx.editMessageText(text, {
    parse_mode: 'Markdown',
    ...helpKeyboard(),
  });
  await ctx.answerCbQuery();
});

bot.action('help_examples', async (ctx) => {
  const text = `
💡 *Примеры использования*

*Открыть шорт BTC:*
\`/s BTC 42000 100 20\`
Шорт на 100 USD, цена 42000, плечо 20x

*Открыть лонг ETH:*
\`/l ETH 2200 50 10\`
Лонг на 50 USD, цена 2200, плечо 10x

*Закрыть позицию:*
\`/cl BTC\` - по рынку
\`/cl BTC 43000\` - лимитом по 43000

*Проверить прокси:*
\`/proxy\` - проверить все аккаунты

*Сигналы (пересылка):*
Просто перешлите сообщение с:
- #TICKER USDT
- Price DEX XX
- Price MEXC XX
- DOUBLE LONG/SHORT

Бот автоматически откроет позиции
на всех аккаунтах с защитой

*Время реакции:*
После каждой операции показывается
время в мс от получения до выставления
  `.trim();

  await ctx.editMessageText(text, {
    parse_mode: 'Markdown',
    ...helpKeyboard(),
  });
  await ctx.answerCbQuery();
});

// ==============================
// ОБРАБОТКА ТЕКСТОВЫХ СООБЩЕНИЙ
// ==============================

bot.on('text', async (ctx) => {
  const text = ctx.message.text.trim();
  const userId = ctx.from.id;
  
  // Пропускаем команды
  if (text.startsWith('/')) return;
  
  const session = getSession(userId);
  
  // Проверяем, ждём ли ввода для аккаунта
  if (session.state.startsWith('waiting_')) {
    const handled = await handleAccountInput(ctx, text);
    if (handled) return;
    
    // Проверяем ввод настроек
    const settingsHandled = await handleSettingsInput(ctx, text);
    if (settingsHandled) return;
    
    // Проверяем ввод TP/SL
    const tpslHandled = await handleTpSlInput(ctx, text);
    if (tpslHandled) return;
  }
  
  // Проверяем, включена ли обработка сигналов
  const settings = configStorage.getSettings();
  if (settings.signalsEnabled) {
    const signalHandled = await processSignalText(ctx, text);
    if (signalHandled) return;
  }
  
  // Неизвестное сообщение - игнорируем
});

// ==============================
// ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ
// ==============================

async function showProxySettings(ctx: Context, accountId: string) {
  const account = configStorage.getAccountById(accountId);
  if (!account) {
    await ctx.reply('❌ Аккаунт не найден');
    return;
  }
  
  const client = clientManager.getClient(accountId);
  const currentType = account.proxyType || 'http';
  const proxyUrl = account.proxyUrl || 'не задан';
  const lastIp = account.lastProxyIp || 'не проверен';
  const verified = account.proxyVerified ? '✅' : '❌';
  
  let text = `🌐 *Настройки прокси: ${account.name}*\n\n`;
  text += `URL: \`${proxyUrl}\`\n`;
  text += `Тип: *${currentType.toUpperCase()}*\n`;
  text += `Статус: ${verified}\n`;
  text += `Последний IP: ${lastIp}\n`;
  
  const keyboard = Markup.inlineKeyboard([
    [
      Markup.button.callback(
        currentType === 'http' ? '✅ HTTP' : 'HTTP',
        `acc_proxy_type_${accountId}_http`
      ),
      Markup.button.callback(
        currentType === 'socks5' ? '✅ SOCKS5' : 'SOCKS5',
        `acc_proxy_type_${accountId}_socks5`
      ),
    ],
    [
      Markup.button.callback('🔄 Проверить прокси', `acc_proxy_check_${accountId}`),
    ],
    [
      Markup.button.callback('🔙 К аккаунту', `acc_view_${accountId}`),
    ],
  ]);
  
  await ctx.editMessageText(text, {
    parse_mode: 'Markdown',
    ...keyboard,
  });
}

async function showAllBalances(ctx: Context) {
  const accounts = configStorage.getEnabledAccounts();
  
  if (accounts.length === 0) {
    await ctx.editMessageText(
      '⚠️ Нет активных аккаунтов',
      { ...backKeyboard('menu_main') }
    );
    return;
  }
  
  let text = '💰 *Баланс аккаунтов*\n\n';
  
  for (const acc of accounts) {
    const client = clientManager.getClient(acc.id);
    if (!client) {
      text += `❌ ${acc.name}: не инициализирован\n`;
      continue;
    }
    
    const balance = await client.getBalance();
    if (!balance) {
      text += `❌ ${acc.name}: ошибка\n`;
      continue;
    }
    
    const masterMark = acc.isMaster ? ' 👑' : '';
    text += `*${acc.name}*${masterMark}:\n`;
    text += `  💵 Доступно: ${formatUsd(balance.available)}\n`;
    text += `  🔒 Заморожено: ${formatUsd(balance.frozen)}\n`;
    text += `  📊 Всего: ${formatUsd(balance.total)}\n\n`;
  }
  
  await ctx.editMessageText(text, {
    parse_mode: 'Markdown',
    ...backKeyboard('menu_main'),
  });
}

async function showStats(ctx: Context) {
  const accounts = configStorage.getAccounts();
  const settings = configStorage.getSettings();
  const userIds = configStorage.getTelegramUserIds();
  
  let text = '📊 *Статистика бота*\n\n';
  text += `*Аккаунты:*\n`;
  text += `├ Всего: ${accounts.length}\n`;
  text += `├ Активных: ${accounts.filter(a => a.enabled).length}\n`;
  text += `└ С прокси: ${accounts.filter(a => a.proxyUrl).length}\n\n`;
  
  text += `*Авторизованные пользователи:*\n`;
  text += `└ ${userIds.length} чел.\n\n`;
  
  text += `*Текущие настройки:*\n`;
  text += `├ Задержки: ${settings.delayMinMs}-${settings.delayMaxMs}ms\n`;
  text += `├ Отклонение цены: ±${settings.priceDeviationPercent}%\n`;
  text += `├ Разброс плеча: 0-${settings.leverageSpread}\n`;
  text += `└ Сигналы: ${settings.signalsEnabled ? '✅' : '❌'}\n`;
  
  await ctx.editMessageText(text, {
    parse_mode: 'Markdown',
    ...backKeyboard('menu_main'),
  });
}

// ==============================
// ИНИЦИАЛИЗАЦИЯ КЛИЕНТОВ
// ==============================

async function initializeClients() {
  const accounts = configStorage.getAccounts();
  
  if (accounts.length === 0) {
    log('[Init]', '⚠️ Нет аккаунтов для инициализации');
    return;
  }
  
  log('[Init]', `🔄 Инициализация ${accounts.length} аккаунтов...`);
  
  for (const account of accounts) {
    if (!account.enabled) {
      log('[Init]', `⏭ ${account.name}: отключен`);
      continue;
    }
    
    try {
      const client = clientManager.initClient(account);
      log('[Init]', `✅ ${account.name}: инициализирован`);
      
      // Проверяем прокси в фоне
      if (account.proxyUrl) {
        client.checkProxyIp().then(result => {
          if (result.success) {
            configStorage.updateProxyStatus(account.id, result.ip || null, true);
          } else {
            logError('[Init]', `${account.name}: прокси не работает - ${result.error}`);
            configStorage.updateProxyStatus(account.id, null, false);
          }
        }).catch(() => {});
      }
    } catch (err) {
      logError('[Init]', `${account.name}: ошибка инициализации`, err);
    }
  }
  
  log('[Init]', `✅ Инициализировано клиентов: ${clientManager.getAllClients().length}`);
}

// ==============================
// ИМПОРТ ИЗ СТАРОГО ФОРМАТА
// ==============================

function migrateFromOldFormat() {
  const mexcTokensRaw = process.env.MEXC_TOKENS;
  
  if (!mexcTokensRaw) return;
  
  const accounts = configStorage.getAccounts();
  if (accounts.length > 0) {
    log('[Migration]', 'ℹ️ Аккаунты уже существуют, пропускаем миграцию из MEXC_TOKENS');
    return;
  }
  
  log('[Migration]', '🔄 Обнаружен MEXC_TOKENS, импортируем аккаунты...');
  
  const imported = configStorage.importFromEnvFormat(mexcTokensRaw);
  log('[Migration]', `✅ Импортировано аккаунтов: ${imported}`);
}

// ==============================
// ЗАПУСК БОТА
// ==============================

(async () => {
  try {
    // Миграция из старого формата (если есть)
    migrateFromOldFormat();
    
    // Инициализация клиентов MEXC
    await initializeClients();
    
    // Запуск бота
    await bot.launch();
    log('[Bot]', '✅ Бот запущен и слушает сообщения');
    log('[Bot]', `👤 Авторизованы пользователи: ${AUTH_USER_IDS.join(', ')}`);
    
  } catch (err) {
    logError('[Bot]', 'Ошибка запуска бота:', err);
    process.exit(1);
  }
})();

// Graceful shutdown
process.once('SIGINT', () => {
  log('[Bot]', '🛑 Получен SIGINT, останавливаем бота...');
  bot.stop('SIGINT');
});

process.once('SIGTERM', () => {
  log('[Bot]', '🛑 Получен SIGTERM, останавливаем бота...');
  bot.stop('SIGTERM');
});
