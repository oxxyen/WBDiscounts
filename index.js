require('dotenv').config();
const TelegramBot = require('node-telegram-bot-api');
const axios = require('axios');
const sqlite3 = require('sqlite3').verbose();
const fs = require('fs');
const path = require('path');

const PAGE_SIZE = parseInt(process.env.PAGE_SIZE) || 50;
const DB_PATH = path.join(__dirname, 'data', 'deals.db');
if (!fs.existsSync(path.dirname(DB_PATH))) fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

// --- SQLite база ---
const db = new sqlite3.Database(DB_PATH);
db.serialize(() => {
    db.run(`CREATE TABLE IF NOT EXISTS favorites (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        platform TEXT,
        product_id TEXT,
        name TEXT,
        url TEXT,
        price INTEGER
    )`);
});

// --- Инициализация бота ---
if (!process.env.TELEGRAM_BOT_TOKEN) {
    console.error('ERROR: TELEGRAM_BOT_TOKEN not found in .env file');
    process.exit(1);
}
const bot = new TelegramBot(process.env.TELEGRAM_BOT_TOKEN, { polling: true });
bot.session = {};

// --- Wildberries парсер ---
async function parseWB(page = 1, minDiscount = 0, keyword = '') {
    try {
        const url = `https://catalog.wb.ru/catalog/0/catalog?appType=1&curr=rub&sort=discount&page=${page}&limit=${PAGE_SIZE}`;
        const res = await axios.get(url);
        const items = res.data.data.products || [];
        return items
            .filter(p => p.sale && p.sale >= minDiscount)
            .filter(p => keyword === '' || p.name.toLowerCase().includes(keyword.toLowerCase()))
            .map(p => ({
                id: p.id,
                name: p.name,
                price: p.priceU / 100,
                oldPrice: p.salePriceU ? p.salePriceU / 100 : null,
                discount: p.sale ? `${p.sale}%` : '-',
                brand: p.brand,
                url: `https://www.wildberries.ru/catalog/${p.id}/detail.aspx`,
                photo: p.media?.[0]?.file ? `https://images.wbstatic.net/c/${p.media[0].file}` : null
            }));
    } catch (err) {
        console.error('WB parse error:', err.message);
        return [];
    }
}

// --- Ozon парсер ---
async function parseOZON(page = 1, minDiscount = 0, keyword = '') {
    try {
        const url = `https://www.ozon.ru/api/composer-api.bx/page/json/v2?url=/category/ozon-smartphones?sorting=discount&page=${page}&page_size=${PAGE_SIZE}`;
        const res = await axios.get(url);
        const items = res.data.widgets?.flatMap(w => w.data?.products || []) || [];
        return items
            .filter(p => p.price?.discount_percent >= minDiscount)
            .filter(p => keyword === '' || p.name.toLowerCase().includes(keyword.toLowerCase()))
            .map(p => ({
                id: p.id,
                name: p.name,
                price: p.price.value,
                oldPrice: p.price.discounted_value,
                discount: `${p.price.discount_percent || 0}%`,
                brand: p.vendor,
                url: `https://www.ozon.ru/product/${p.id}`,
                photo: p.images?.[0]?.sizes?.[0]?.url || null
            }));
    } catch (err) {
        console.error('OZON parse error:', err.message);
        return [];
    }
}

// --- Форматирование сообщения ---
function formatProducts(products) {
    return products.map((p, i) => {
        const photo = p.photo ? `\n[‎](${p.photo})` : '';
        return `${i + 1}. ${p.name}\nБренд: ${p.brand}\nЦена: ${p.price}${p.oldPrice ? ` (было ${p.oldPrice})` : ''}\nСкидка: ${p.discount}\nСсылка: ${p.url}${photo}`;
    }).join('\n\n');
}

// --- Клавиатуры ---
function createPlatformKeyboard() {
    return { reply_markup: { inline_keyboard: [[{ text: 'Wildberries', callback_data: 'platform_wb' }],[{ text: 'Ozon', callback_data: 'platform_ozon' }]] } };
}
function createDiscountKeyboard() {
    return { reply_markup: { inline_keyboard: [[{ text: '≥30%', callback_data: 'min_30' }],[{ text: '≥50%', callback_data: 'min_50' }],[{ text: 'Назад', callback_data: 'main_menu' }]] } };
}

// --- Бот обработчики ---
bot.onText(/\/start/, async (msg) => {
    await bot.sendMessage(msg.chat.id, '🔥 Скидки WB+OZON\nВыберите платформу:', createPlatformKeyboard());
});

bot.on('callback_query', async (q) => {
    const chatId = q.message.chat.id;
    const msgId = q.message.message_id;
    await bot.answerCallbackQuery(q.id);

    const data = q.data;
    if (data === 'main_menu') await bot.editMessageText('Выберите платформу:', { chat_id: chatId, message_id: msgId, ...createPlatformKeyboard() });
    else if (data.startsWith('platform_')) {
        bot.session[chatId] = { platform: data.split('_')[1], minDiscount: 0, page: 1 };
        await bot.editMessageText('Выберите минимальную скидку:', { chat_id: chatId, message_id: msgId, ...createDiscountKeyboard() });
    } else if (data.startsWith('min_')) {
        const minDiscount = parseInt(data.split('_')[1]);
        bot.session[chatId].minDiscount = minDiscount;
        await bot.editMessageText(`Загрузка товаров с ${minDiscount}% скидкой...`, { chat_id: chatId, message_id: msgId });
        const sess = bot.session[chatId];
        let products = [];
        if (sess.platform === 'wb') products = await parseWB(sess.page, sess.minDiscount);
        else products = await parseOZON(sess.page, sess.minDiscount);
        if (!products.length) return bot.editMessageText('Товары не найдены.', { chat_id: chatId, message_id: msgId });
        await bot.editMessageText(formatProducts(products.slice(0, PAGE_SIZE)), { chat_id: chatId, message_id: msgId, parse_mode: 'Markdown', disable_web_page_preview: false });
    }
});

// --- Поиск ---
bot.onText(/\/search (.+)/, async (msg, match) => {
    const keyword = match[1];
    await bot.sendMessage(msg.chat.id, `Поиск: ${keyword}...`);
    const wb = await parseWB(1, 30, keyword);
    const ozon = await parseOZON(1, 30, keyword);
    const products = wb.concat(ozon);
    if (!products.length) return bot.sendMessage(msg.chat.id, 'Ничего не найдено.');
    bot.sendMessage(msg.chat.id, formatProducts(products.slice(0, PAGE_SIZE)), { parse_mode: 'Markdown', disable_web_page_preview: false });
});

console.log('Deals-bot WB+OZON started. PAGE_SIZE=', PAGE_SIZE);
