require('dotenv').config();
const TelegramBot = require('node-telegram-bot-api');
const axios = require('axios');
const cheerio = require('cheerio');
const fs = require('fs');
const path = require('path');

// Проверка токена
if (!process.env.TELEGRAM_BOT_TOKEN) {
    console.error('ERROR: TELEGRAM_BOT_TOKEN not found in .env file');
    process.exit(1);
}

const bot = new TelegramBot(process.env.TELEGRAM_BOT_TOKEN, {
    polling: {
        interval: 300,
        autoStart: true,
        params: { timeout: 10, limit: 100 }
    },
    request: { timeout: 30000 }
});

// Конфигурация
const PAGE_SIZE = 50;
const CACHE_TTL = 5 * 60 * 1000; // 5 минут
const REQUEST_DELAY_MS = 600;
const MIN_DISCOUNT_PERCENT = 20; // минимальная скидка 20%
const FAVORITES_FILE = path.resolve(__dirname, 'favorites.json');

const cache = new Map();

// Утилиты
function delay(ms) {
    return new Promise(r => setTimeout(r, ms));
}
function cacheGet(key) {
    const v = cache.get(key);
    if (!v) return null;
    if (Date.now() - v.timestamp > CACHE_TTL) {
        cache.delete(key);
        return null;
    }
    return v.data;
}
function cacheSet(key, data) {
    cache.set(key, { timestamp: Date.now(), data });
}
function loadFavorites() {
    try {
        const raw = fs.readFileSync(FAVORITES_FILE, 'utf-8');
        return JSON.parse(raw);
    } catch (e) {
        return {};
    }
}
function saveFavorites(fav) {
    try {
        fs.writeFileSync(FAVORITES_FILE, JSON.stringify(fav, null, 2), 'utf-8');
    } catch (e) {
        console.error('Error saving favorites:', e.message);
    }
}

// --- ПАРСЕРЫ и КАТЕГОРИИ ---

// Категории Wildberries
async function getCategoriesWildberries() {
    const cacheKey = 'cats_wb';
    const cached = cacheGet(cacheKey);
    if (cached) return cached;

    const url = 'https://www.wildberries.ru/catalog';
    try {
        await delay(REQUEST_DELAY_MS);
        const resp = await axios.get(url, { headers: { 'User-Agent': DEFAULT_HEADERS['User-Agent'] } });
        const $ = cheerio.load(resp.data);

        const cats = [];
        $('a.menu-catalog__link').each((i, el) => {
            if (cats.length >= 30) return false;
            const $el = $(el);
            const name = $el.text().trim();
            const href = $el.attr('href');
            if (name && href && href.includes('/catalog/')) {
                const idMatch = href.match(/\/catalog\/([^\/]+)\//);
                const id = idMatch ? idMatch[1] : href;
                cats.push({ id, name, url: href.startsWith('http') ? href : `https://www.wildberries.ru${href}` });
            }
        });

        const result = cats.length ? cats : [{ id: 'all', name: 'Все категории', url: 'https://www.wildberries.ru/catalog/discounts' }];
        cacheSet(cacheKey, result);
        return result;
    } catch (e) {
        console.error('getCategoriesWildberries error:', e.message);
        return [{ id: 'all', name: 'Все категории', url: 'https://www.wildberries.ru/catalog/discounts' }];
    }
}

// Категории Ozon
async function getCategoriesOzon() {
    const cacheKey = 'cats_oz';
    const cached = cacheGet(cacheKey);
    if (cached) return cached;

    const url = 'https://www.ozon.ru/category/';
    try {
        await delay(REQUEST_DELAY_MS);
        const resp = await axios.get(url, { headers: { 'User-Agent': DEFAULT_HEADERS['User-Agent'] } });
        const $ = cheerio.load(resp.data);

        const cats = [];
        $('a[href*="/category/"]').each((i, el) => {
            if (cats.length >= 30) return false;
            const $el = $(el);
            const name = $el.text().trim();
            const href = $el.attr('href');
            if (name && href && href.includes('/category/')) {
                const slugMatch = href.match(/\/category\/([^\/]+)\/?/);
                const slug = slugMatch ? slugMatch[1] : href;
                cats.push({ slug, name, url: href.startsWith('http') ? href : `https://www.ozon.ru${href}` });
            }
        });

        const result = cats.length ? cats : [{ slug: 'all', name: 'Все категории', url: 'https://www.ozon.ru' }];
        cacheSet(cacheKey, result);
        return result;
    } catch (e) {
        console.error('getCategoriesOzon error:', e.message);
        return [{ slug: 'all', name: 'Все категории', url: 'https://www.ozon.ru' }];
    }
}

// Далее: парсеры товаров (Wildberries и Ozon) — с фильтрацией по скидке
const DEFAULT_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Accept-Language': 'ru-RU,ru;q=0.9'
};

async function parseWildberries(categoryId = null, page = 1, limit = PAGE_SIZE) {
    const cacheKey = `wb:${categoryId || 'all'}:${page}:${limit}`;
    const cached = cacheGet(cacheKey);
    if (cached) return cached;

    let url;
    if (categoryId && categoryId !== 'all') {
        url = `https://www.wildberries.ru/catalog/${categoryId}/discount?page=${page}`;
    } else {
        url = `https://www.wildberries.ru/catalog/discounts?page=${page}`;
    }

    try {
        await delay(REQUEST_DELAY_MS);
        const resp = await axios.get(url, { headers: DEFAULT_HEADERS, timeout: 20000 });
        const $ = cheerio.load(resp.data);

        const products = [];
        const cardSelectors = ['.product-card', '.j-card-item', '.product-card__wrapper'];
        let cards = $(cardSelectors.join(','));
        if (!cards.length) cards = $('[data-nm-id]').slice(0, limit);

        cards.each((i, el) => {
            if (products.length >= limit) return false;
            const card = $(el);

            const name = (card.find('.product-card__name').text().trim()
                        || card.attr('data-name') || '').trim();

            let price = card.find('.price-commission__current-price, .lower-price, .price .lower-price').first().text().trim();
            let oldPrice = card.find('.price-commission__old-price, .old-price').first().text().trim();

            if (!price) {
                const priceData = card.attr('data-discount-price') || card.attr('data-price');
                if (priceData) price = String(priceData);
            }

            let image = card.find('img').attr('src') || card.find('img').attr('data-src');
            if (image && image.startsWith('//')) image = 'https:' + image;

            let href = card.find('a').attr('href') || card.attr('data-url') || '';
            if (href && !href.startsWith('http')) href = `https://www.wildberries.ru${href}`;
            const idMatch = href.match(/\/(\d+)(?:\/|$)/);
            const id = idMatch ? idMatch[1] : `wb_${i}_${Date.now()}`;

            const brand = card.find('.product-card__brand').text().trim() || '';

            let discount = '';
            try {
                const oldNum = parseInt((oldPrice || '').replace(/\D/g, '')) || 0;
                const curNum = parseInt((price || '').replace(/\D/g, '')) || 0;
                if (oldNum && curNum && oldNum > curNum) {
                    discount = `-${Math.round((1 - curNum / oldNum) * 100)}%`;
                }
            } catch (e) {}
            if (!discount) {
                const badge = card.find('.product-card__sale').text().trim();
                if (badge) discount = badge;
            }

            let description = card.find('.product-card__desc').text().trim() || '';

            // фильтрация по минимальной скидке
            let discountPercent = 0;
            const dm = discount.match(/(\d+)%/);
            if (dm) discountPercent = parseInt(dm[1]);
            if (discountPercent < MIN_DISCOUNT_PERCENT) return; // пропускаем

            products.push({
                platform: 'wildberries',
                id,
                name: name || 'Товар Wildberries',
                price: price || '—',
                oldPrice: oldPrice || '',
                discount: discount || '',
                brand: brand || '',
                url: href || `https://www.wildberries.ru/catalog/${id}`,
                image: image || null,
                description
            });
        });

        if (!products.length) {
            products.push({
                platform: 'wildberries',
                id: 'sample-wb-1',
                name: 'Пример товара Wildberries',
                price: '1 299 ₽',
                oldPrice: '1 999 ₽',
                discount: `-${MIN_DISCOUNT_PERCENT}%`,
                brand: 'Пример',
                url: 'https://www.wildberries.ru',
                image: null,
                description: 'Тестовая карточка Wildberries.'
            });
        }

        cacheSet(cacheKey, products);
        return products;
    } catch (error) {
        console.error('Wildberries parse error:', error.message);
        return [];
    }
}

async function parseOzon(categorySlug = null, page = 1, limit = PAGE_SIZE) {
    const cacheKey = `oz:${categorySlug || 'all'}:${page}:${limit}`;
    const cached = cacheGet(cacheKey);
    if (cached) return cached;

    let url;
    if (categorySlug && categorySlug !== 'all') {
        url = `https://www.ozon.ru/category/${categorySlug}/?page=${page}`;
    } else {
        url = `https://www.ozon.ru/category/?page=${page}`;
    }

    try {
        await delay(REQUEST_DELAY_MS + 300);
        const resp = await axios.get(url, { headers: DEFAULT_HEADERS, timeout: 20000 });
        const $ = cheerio.load(resp.data);

        const products = [];
        let cards = $('[data-widget*="searchResultsV2"] .a0a, .tile-hover-target');
        if (!cards.length) {
            cards = $('a').filter((i, el) => {
                const href = $(el).attr('href') || '';
                return /\/product\/|\/context\/product/i.test(href);
            }).slice(0, limit);
        }

        cards.each((i, el) => {
            if (products.length >= limit) return false;
            const card = $(el);

            let name = card.find('[data-test-id="title"]').text().trim()
                    || card.attr('aria-label') || '';
            name = name.trim();

            let price = card.find('.price, .g-price').first().text().trim();
            let oldPrice = card.find('.price-old, .g-price-old').first().text().trim();

            let image = card.find('img').attr('src') || card.find('img').attr('data-src');
            if (image && image.startsWith('//')) image = 'https:' + image;

            let href = card.find('a').attr('href') || '';
            if (href && href.startsWith('/')) href = `https://www.ozon.ru${href}`;
            const idMatch = href.match(/\/(\d+)(?:\/|$)/);
            const id = idMatch ? idMatch[1] : `oz_${i}_${Date.now()}`;

            const brand = card.find('.tile-hover-target__brand').text().trim() || '';

            let discount = '';
            try {
                const oldNum = parseInt((oldPrice || '').replace(/\D/g, '')) || 0;
                const curNum = parseInt((price || '').replace(/\D/g, '')) || 0;
                if (oldNum && curNum && oldNum > curNum) {
                    discount = `-${Math.round((1 - curNum / oldNum) * 100)}%`;
                }
            } catch (e) {}

            let description = card.find('.tile-hover-target__info').text().trim() || '';

            let discountPercent = 0;
            const dm = discount.match(/(\d+)%/);
            if (dm) discountPercent = parseInt(dm[1]);
            if (discountPercent < MIN_DISCOUNT_PERCENT) return;

            products.push({
                platform: 'ozon',
                id,
                name: name || 'Товар Ozon',
                price: price || '—',
                oldPrice: oldPrice || '',
                discount: discount || '',
                brand,
                url: href || 'https://www.ozon.ru',
                image: image || null,
                description
            });
        });

        if (!products.length) {
            products.push({
                platform: 'ozon',
                id: 'sample-oz-1',
                name: 'Пример товара Ozon',
                price: '899 ₽',
                oldPrice: '1 299 ₽',
                discount: `-${MIN_DISCOUNT_PERCENT}%`,
                brand: 'Пример',
                url: 'https://www.ozon.ru',
                image: null,
                description: 'Тестовая карточка Ozon.'
            });
        }

        cacheSet(cacheKey, products);
        return products;
    } catch (e) {
        console.error('Ozon parse error:', e.message);
        return [];
    }
}

async function getProducts(platform, categoryOrSlug, page = 1) {
    if (platform === 'wildberries') {
        return await parseWildberries(categoryOrSlug, page, PAGE_SIZE);
    } else if (platform === 'ozon') {
        return await parseOzon(categoryOrSlug, page, PAGE_SIZE);
    } else {
        return [];
    }
}

// Форматирование текста
function formatProductsText(products, page = 1) {
    if (!products || !products.length) return 'Товары не найдены.';
    const lines = products.map((p, idx) => {
        const index = (page - 1) * PAGE_SIZE + idx + 1;
        return `${index}. ${p.name}\n${p.brand ? `Бренд: ${p.brand} | ` : ''}Цена: ${p.price}${p.oldPrice ? ` (было ${p.oldPrice})` : ''}${p.discount ? ` | ${p.discount}` : ''}\nID: ${p.id}`;
    });
    return lines.join('\n\n');
}

// Генерация клавиатур:
function createPlatformKeyboard() {
    return {
        reply_markup: {
            inline_keyboard: [
                [{ text: 'Wildberries', callback_data: 'platform_wildberries' }],
                [{ text: 'Ozon', callback_data: 'platform_ozon' }],
                [{ text: 'Объединённый поиск', callback_data: 'platform_both' }],
                [{ text: 'Главное меню', callback_data: 'main' }]
            ]
        }
    };
}

function createCategoriesKeyboard(platform, categories) {
    const buttons = categories.map(cat => [{ text: cat.name, callback_data: `category_${platform}_${cat.id || cat.slug}` }]);
    buttons.push([{ text: 'Назад к платформе', callback_data: `choose_platform` }]);
    return { reply_markup: { inline_keyboard: buttons } };
}

function createProductsKeyboard(products, platform, page) {
    const keyboard = [];
    const perRow = 2;
    for (let i = 0; i < products.length; i += perRow) {
        const row = [];
        for (let j = 0; j < perRow; j++) {
            const idx = i + j;
            if (idx >= products.length) break;
            const product = products[idx];
            const text = `${(idx + 1)} ${product.price}`;
            row.push({ text: text.length > 40 ? text.slice(0,37) + '…' : text, callback_data: `product_${platform}_${product.id}` });
        }
        keyboard.push(row);
    }
    const nav = [];
    if (page > 1) nav.push({ text: '⬅ Назад', callback_data: `page_${platform}_${page-1}` });
    nav.push({ text: `Платформа: ${platform}`, callback_data: `choose_platform` });
    nav.push({ text: 'Вперёд ➡', callback_data: `page_${platform}_${page+1}` });
    keyboard.push(nav);
    keyboard.push([
        { text: 'Категории', callback_data: `choose_category_${platform}` },
        { text: 'Добавить в избранное', callback_data: `add_fav_${platform}` }
    ]);
    return { reply_markup: { inline_keyboard: keyboard } };
}

// Работа с избранным
async function addFavorite(chatId, platform, product) {
    const fav = loadFavorites();
    const userFav = fav[chatId] || [];
    // если уже есть — не дублируем
    if (!userFav.find(p => p.platform===platform && p.id===product.id)) {
        userFav.push(product);
        fav[chatId] = userFav;
        saveFavorites(fav);
        await bot.sendMessage(chatId, `✅ Добавлено в избранное: ${product.name}`);
    } else {
        await bot.sendMessage(chatId, `ℹ️ Уже в избранном: ${product.name}`);
    }
}

async function notifyFavorites() {
    const fav = loadFavorites();
    for (const chatId in fav) {
        const userFav = fav[chatId];
        for (const p of userFav) {
            try {
                const products = await getProducts(p.platform, null, 1);
                const found = products.find(x => x.id === p.id);
                if (found) {
                    // сравниваем цену
                    if (found.price !== p.price) {
                        await bot.sendMessage(chatId, `🔔 Изменение цены!\n${found.name}\nСтарая цена: ${p.price}\nНовая цена: ${found.price}\nСсылка: ${found.url}`);
                        // обновляем цену
                        p.price = found.price;
                    }
                }
            } catch (e) {
                console.error('notifyFavorites error:', e.message);
            }
        }
    }
    saveFavorites(fav);
}

// Запуск уведомлений каждые 10 минут
setInterval(notifyFavorites, 10 * 60 * 1000);

// Обработчики сообщений и callback
bot.onText(/\/start/, async (msg) => {
    const chatId = msg.chat.id;
    const text = `Привет! Я монитор скидок Wildberries и Ozon.\nМинимальная скидка: ${MIN_DISCOUNT_PERCENT}%\nКол-во товаров на страницу: ${PAGE_SIZE}`;
    await bot.sendMessage(chatId, text, createPlatformKeyboard());
});

bot.onText(/\/help/, async (msg) => {
    const chatId = msg.chat.id;
    const text = `Команды:\n/start — начать\n/help — помощь`;
    await bot.sendMessage(chatId, text, createPlatformKeyboard());
});

bot.on('callback_query', async (query) => {
    const chatId = query.message.chat.id;
    const msgId = query.message.message_id;
    const data = query.data;

    try {
        await bot.answerCallbackQuery(query.id);
    } catch {}

    try {
        if (data === 'main') {
            await bot.editMessageText('Главное меню:', { chat_id: chatId, message_id: msgId, ...createPlatformKeyboard() });
            return;
        }

        if (data === 'choose_platform') {
            await bot.editMessageText('Выберите платформу:', { chat_id: chatId, message_id: msgId, ...createPlatformKeyboard() });
            return;
        }

        if (data === 'platform_wildberries') {
            await bot.editMessageText('Загрузка Wildberries — страница 1…', { chat_id: chatId, message_id: msgId });
            const products = await getProducts('wildberries', null, 1);
            const text = `Скидки (Wildberries) — страница 1\n\n${formatProductsText(products, 1)}`;
            await bot.editMessageText(text, { chat_id: chatId, message_id: msgId, ...createProductsKeyboard(products, 'wildberries', 1) });
            return;
        }

        if (data === 'platform_ozon') {
            await bot.editMessageText('Загрузка Ozon — страница 1…', { chat_id: chatId, message_id: msgId });
            const products = await getProducts('ozon', null, 1);
            const text = `Скидки (Ozon) — страница 1\n\n${formatProductsText(products, 1)}`;
            await bot.editMessageText(text, { chat_id: chatId, message_id: msgId, ...createProductsKeyboard(products, 'ozon', 1) });
            return;
        }

        if (data === 'platform_both') {
            await bot.editMessageText('Загрузка обеих платформ — страница 1…', { chat_id: chatId, message_id: msgId });
            const [wb, oz] = await Promise.all([getProducts('wildberries', null, 1), getProducts('ozon', null, 1)]);
            const merged = [...wb.slice(0, PAGE_SIZE/2), ...oz.slice(0, PAGE_SIZE/2)].slice(0, PAGE_SIZE);
            const text = `Объединённый список — страница 1\n\n${formatProductsText(merged, 1)}`;
            await bot.editMessageText(text, { chat_id: chatId, message_id: msgId, ...createProductsKeyboard(merged, 'both', 1) });
            return;
        }

        if (data.startsWith('choose_category_')) {
            const platform = data.split('_')[2];
            if (platform === 'wildberries') {
                const cats = await getCategoriesWildberries();
                await bot.editMessageText('Выберите категорию Wildberries:', { chat_id: chatId, message_id: msgId, ...createCategoriesKeyboard(platform, cats) });
            } else if (platform === 'ozon') {
                const cats = await getCategoriesOzon();
                await bot.editMessageText('Выберите категорию Ozon:', { chat_id: chatId, message_id: msgId, ...createCategoriesKeyboard(platform, cats) });
            } else {
                await bot.editMessageText('Неподдерживаемая платформа.', { chat_id: chatId, message_id: msgId });
            }
            return;
        }

        if (data.startsWith('category_')) {
            // формат: category_platform_idOrSlug
            const parts = data.split('_');
            const platform = parts[1];
            const catId = parts.slice(2).join('_');
            await bot.editMessageText(`Загрузка платформы ${platform} — категория ${catId} — страница 1…`, { chat_id: chatId, message_id: msgId });
            const products = await getProducts(platform, catId, 1);
            const text = `Скидки — ${platform} — категория ${catId} — страница 1\n\n${formatProductsText(products,1)}`;
            await bot.editMessageText(text, { chat_id: chatId, message_id: msgId, ...createProductsKeyboard(products, platform, 1) });
            return;
        }

        if (data.startsWith('page_')) {
            const parts = data.split('_');
            const platform = parts[1];
            const pageNum = parseInt(parts[3]) || 1;
            await bot.editMessageText(`Загрузка платформы ${platform} — страница ${pageNum}…`, { chat_id: chatId, message_id: msgId });
            if (platform === 'both') {
                const [wb, oz] = await Promise.all([getProducts('wildberries', null, pageNum), getProducts('ozon', null, pageNum)]);
                const merged = [...wb.slice(0, PAGE_SIZE/2), ...oz.slice(0, PAGE_SIZE/2)].slice(0, PAGE_SIZE);
                const text = `Объединённый список — страница ${pageNum}\n\n${formatProductsText(merged, pageNum)}`;
                await bot.editMessageText(text, { chat_id: chatId, message_id: msgId, ...createProductsKeyboard(merged, 'both', pageNum) });
            } else {
                const products = await getProducts(platform, null, pageNum);
                const text = `Скидки (${platform}) — страница ${pageNum}\n\n${formatProductsText(products, pageNum)}`;
                await bot.editMessageText(text, { chat_id: chatId, message_id: msgId, ...createProductsKeyboard(products, platform, pageNum) });
            }
            return;
        }

        if (data.startsWith('product_')) {
            const parts = data.split('_');
            const platform = parts[1];
            const id = parts.slice(2).join('_');
            await showProductDetail(chatId, msgId, platform, id);
            return;
        }

        if (data.startsWith('add_fav_')) {
            const platform = data.split('_')[2];
            // получаем последнюю загруженную страничку из кэша
            const listKeyPrefix = platform === 'wildberries' ? 'wb:' : platform === 'ozon' ? 'oz:' : null;
            if (!listKeyPrefix) {
                await bot.sendMessage(chatId, 'Не могу добавить в избранное: неизвестная платформа.');
                return;
            }
            // берем последний кэш-список
            const keys = Array.from(cache.keys()).filter(k => k.startsWith(listKeyPrefix));
            if (!keys.length) {
                await bot.sendMessage(chatId, 'Сначала загрузите список товаров этой платформы.');
                return;
            }
            const lastKey = keys[keys.length-1];
            const list = cacheGet(lastKey);
            if (!list || !list.length) {
                await bot.sendMessage(chatId, 'Список товаров недоступен.');
                return;
            }
            // добавим первый товар на странице как пример (или можно выбрать конкретный)
            const product = list[0];
            await addFavorite(chatId, platform, product);
            return;
        }

        // обратная кнопка
        if (data === 'back_to_list') {
            await bot.editMessageText('Вернулись к списку. Выберите платформу:', { chat_id: chatId, message_id: msgId, ...createPlatformKeyboard() });
            return;
        }

        console.log('Unhandled callback:', data);
    } catch (err) {
        console.error('callback_query handling error:', err.message);
        await bot.sendMessage(chatId, 'Произошла ошибка. Попробуйте ещё раз.');
    }
});

// Показ подробной карточки
async function showProductDetail(chatId, messageId, platform, productId) {
    const keys = Array.from(cache.keys()).filter(k => k.startsWith(platform === 'wildberries' ? 'wb:' : 'oz:'));
    let found = null;
    for (const k of keys) {
        const list = cacheGet(k);
        if (!list) continue;
        const p = list.find(x => x.id === productId);
        if (p) { found = p; break; }
    }
    if (!found) {
        const url = platform === 'wildberries' ? `https://www.wildberries.ru/catalog/${productId}/detail.aspx` : `https://www.ozon.ru/product/${productId}/`;
        await bot.sendMessage(chatId, `Не удалось получить полную информацию. Открыть на сайте: ${url}`, {
            reply_markup: { inline_keyboard: [[{ text: 'Открыть товар', url }], [{ text: 'Назад', callback_data: 'back_to_list' }]] }
        });
        return;
    }
    const caption = `🔹 ${found.name}\n${found.brand ? `Бренд: ${found.brand}\n` : ''}Цена: ${found.price}${found.oldPrice ? ` (было ${found.oldPrice})\n` : '\n'}${found.discount ? `Скидка: ${found.discount}\n` : ''}${found.description ? `\n${found.description}\n` : ''}Ссылка: ${found.url}`;
    try {
        if (found.image) {
            await bot.sendPhoto(chatId, found.image, { caption, reply_markup: { inline_keyboard: [[{ text: 'Открыть товар', url: found.url }], [{ text: 'Назад к списку', callback_data: 'back_to_list' }]] } });
        } else {
            await bot.sendMessage(chatId, caption, { reply_markup: { inline_keyboard: [[{ text: 'Открыть товар', url: found.url }], [{ text: 'Назад к списку', callback_data: 'back_to_list' }]] } });
        }
    } catch (e) {
        console.error('Error send detail:', e.message);
        await bot.sendMessage(chatId, caption, { reply_markup: { inline_keyboard: [[{ text: 'Открыть товар', url: found.url }], [{ text: 'Назад к списку', callback_data: 'back_to_list' }]] } });
    }
}

bot.on('polling_error', err => console.error('Polling error', err.message));
bot.on('error', err => console.error('Bot error', err.message));

console.log('Deals-bot started. Platforms: Wildberries & Ozon. PAGE_SIZE=', PAGE_SIZE);
