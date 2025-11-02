require('dotenv').config();
const TelegramBot = require('node-telegram-bot-api');
const axios = require('axios');
const cheerio = require('cheerio');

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

// Кэш данных
const cache = new Map();
const CACHE_TTL = 300000; // 5 минут

// Основной парсер Wildberries
class WildberriesParser {
    constructor() {
        this.baseUrls = {
            catalog: 'https://www.wildberries.ru/catalog',
            discount: 'https://www.wildberries.ru/catalog/discounts'
        };
        
        this.headers = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
            'Accept-Language': 'ru-RU,ru;q=0.9,en;q=0.8'
        };
    }

    async delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    // Получение категорий
    async getCategories() {
        const cacheKey = 'categories';
        const cached = cache.get(cacheKey);
        if (cached && Date.now() - cached.timestamp < CACHE_TTL) {
            return cached.data;
        }

        try {
            console.log('Fetching categories...');
            const response = await axios.get(this.baseUrls.catalog, {
                headers: this.headers,
                timeout: 15000
            });
            
            const $ = cheerio.load(response.data);
            const categories = [];
            
            // Основные селекторы для категорий
            const selectors = [
                '.menu-catalog a.menu-catalog__link',
                '[data-tag="leftMenu"] a',
                '.left-menu a'
            ];
            
            for (const selector of selectors) {
                $(selector).each((i, elem) => {
                    if (categories.length >= 15) return false;
                    
                    const $elem = $(elem);
                    const name = $elem.text().trim();
                    const href = $elem.attr('href');
                    
                    if (name && href && href.includes('/catalog/')) {
                        const idMatch = href.match(/\/(\d+)\/?/);
                        if (idMatch && name.length < 50) {
                            categories.push({
                                id: idMatch[1],
                                name: name,
                                url: href.startsWith('http') ? href : `https://www.wildberries.ru${href}`
                            });
                        }
                    }
                });
                if (categories.length > 0) break;
            }
            
            const result = categories.length > 0 ? categories : this.getDefaultCategories();
            cache.set(cacheKey, { data: result, timestamp: Date.now() });
            return result;
        } catch (error) {
            console.error('Categories error:', error.message);
            return this.getDefaultCategories();
        }
    }

    // Поиск товаров со скидками
    async findDiscountedProducts(categoryId = null, limit = 20) {
        await this.delay(1000);
        
        try {
            let url;
            if (categoryId && categoryId !== 'all') {
                url = `https://www.wildberries.ru/catalog/${categoryId}/discount`;
            } else {
                url = this.baseUrls.discount;
            }
            
            console.log(`Fetching discounts from: ${url}`);
            const response = await axios.get(url, {
                headers: this.headers,
                timeout: 20000
            });
            
            const $ = cheerio.load(response.data);
            const products = [];
            
            // Парсим товары
            $('.product-card').each((i, elem) => {
                if (products.length >= limit) return false;
                
                const product = this.parseProductCard($(elem), $);
                if (product && this.isSignificantDiscount(product)) {
                    products.push(product);
                }
            });
            
            return products.length > 0 ? products : this.getSampleProducts();
        } catch (error) {
            console.error('Discounts error:', error.message);
            return this.getSampleProducts();
        }
    }

    parseProductCard($card, $) {
        try {
            const name = $card.find('.product-card__name').text().trim() || 'Товар';
            const price = $card.find('.price__lower').text().trim();
            const oldPrice = $card.find('.price__old').text().trim();
            const discount = $card.find('.product-card__sale').text().trim();
            const brand = $card.find('.product-card__brand').text().trim();
            
            const link = $card.find('a').attr('href');
            const articleMatch = link ? link.match(/\/(\d+)\//) : null;
            const article = articleMatch ? articleMatch[1] : 'N/A';
            
            return {
                name: name.substring(0, 100),
                price: price || 'Цена не указана',
                oldPrice: oldPrice || '',
                discount: discount || this.calculateDiscount(oldPrice, price),
                article: article,
                brand: brand || 'Не указан',
                url: link ? `https://www.wildberries.ru${link}` : 'https://www.wildberries.ru'
            };
        } catch (error) {
            console.error('Product parsing error:', error);
            return null;
        }
    }

    calculateDiscount(oldPrice, newPrice) {
        try {
            const old = parseInt(oldPrice.replace(/[^\d]/g, ''));
            const current = parseInt(newPrice.replace(/[^\d]/g, ''));
            if (old && current && old > current) {
                const discount = Math.round((1 - current / old) * 100);
                return `-${discount}%`;
            }
        } catch (e) {}
        return '-0%';
    }

    isSignificantDiscount(product) {
        const discountMatch = product.discount.match(/(\d+)%/);
        return discountMatch ? parseInt(discountMatch[1]) >= 20 : true;
    }

    getDefaultCategories() {
        return [
            { id: 'women', name: 'Женская одежда', url: 'https://www.wildberries.ru/catalog/zhenshchinam' },
            { id: 'men', name: 'Мужская одежда', url: 'https://www.wildberries.ru/catalog/muzhchinam' },
            { id: 'kids', name: 'Детские товары', url: 'https://www.wildberries.ru/catalog/detyam' },
            { id: 'electronics', name: 'Электроника', url: 'https://www.wildberries.ru/catalog/elektronika' },
            { id: 'home', name: 'Дом и сад', url: 'https://www.wildberries.ru/catalog/dom-i-dacha' }
        ];
    }

    getSampleProducts() {
        return [{
            name: 'Пример товара со скидкой',
            price: '1 999 ₽',
            oldPrice: '2 999 ₽',
            discount: '-33%',
            article: '12345678',
            brand: 'Бренд',
            url: 'https://www.wildberries.ru'
        }];
    }
}

const parser = new WildberriesParser();

// Форматирование текста товаров
function formatProductsText(products) {
    return products.map((product, index) => 
        `${index + 1}. ${product.name}\n` +
        `Артикул: ${product.article} | Бренд: ${product.brand}\n` +
        `Цена: ${product.price} ${product.oldPrice ? `(было ${product.oldPrice})` : ''}\n` +
        `Скидка: ${product.discount}\n` +
        `Ссылка: ${product.url}`
    ).join('\n\n');
}

// Клавиатуры
function createMainKeyboard() {
    return {
        reply_markup: {
            inline_keyboard: [
                [{ text: 'Категории', callback_data: 'show_categories' }],
                [{ text: 'Скидки', callback_data: 'show_discounts' }],
                [{ text: 'Помощь', callback_data: 'show_help' }]
            ]
        }
    };
}

function createCategoriesKeyboard(categories) {
    const buttons = categories.map(cat => 
        [{ text: cat.name, callback_data: `category_${cat.id}` }]
    );
    
    buttons.push([
        { text: 'Назад', callback_data: 'main_menu' },
        { text: 'Все скидки', callback_data: 'show_discounts' }
    ]);
    
    return { reply_markup: { inline_keyboard: buttons } };
}

function createProductsKeyboard(products, categoryId = 'all', page = 0) {
    const buttons = products.map((product, index) => [
        { 
            text: `Товар ${index + 1} - ${product.price}`,
            url: product.url
        }
    ]);
    
    const navButtons = [];
    if (page > 0) {
        navButtons.push({ 
            text: 'Назад', 
            callback_data: `page_${categoryId}_${page - 1}` 
        });
    }
    
    navButtons.push({ 
        text: 'Категории', 
        callback_data: 'show_categories' 
    });
    
    if (products.length >= 20) {
        navButtons.push({ 
            text: 'Далее', 
            callback_data: `page_${categoryId}_${page + 1}` 
        });
    }
    
    buttons.push(navButtons);
    
    return { reply_markup: { inline_keyboard: buttons } };
}

// Безопасное редактирование сообщений
async function safeEditMessage(chatId, messageId, text, options = {}) {
    try {
        await bot.editMessageText(text, {
            chat_id: chatId,
            message_id: messageId,
            ...options
        });
        return true;
    } catch (error) {
        if (error.response?.body?.error_code === 400 && 
            error.response.body.description.includes('message is not modified')) {
            return true; // Игнорируем ошибку "не изменено"
        }
        console.error('Edit message error:', error.message);
        return false;
    }
}

// Команда /start
bot.onText(/\/start/, async (msg) => {
    const chatId = msg.chat.id;
    
    const welcomeText = `Мониторинг скидок Wildberries

Основные функции:
• Поиск товаров со скидками
• Навигация по категориям
• Прямые ссылки на товары

Используйте кнопки ниже для навигации.`;
    
    try {
        await bot.sendMessage(chatId, welcomeText, createMainKeyboard());
    } catch (error) {
        console.error('Start command error:', error.message);
    }
});

// Команда /categories
bot.onText(/\/categories/, async (msg) => {
    const chatId = msg.chat.id;
    
    const loadingMsg = await bot.sendMessage(chatId, 'Загрузка категорий...');
    
    try {
        const categories = await parser.getCategories();
        
        await safeEditMessage(
            chatId,
            loadingMsg.message_id,
            'Выберите категорию для просмотра скидок:',
            createCategoriesKeyboard(categories)
        );
    } catch (error) {
        await safeEditMessage(
            chatId,
            loadingMsg.message_id,
            'Ошибка загрузки категорий. Попробуйте позже.'
        );
    }
});

// Команда /discounts
bot.onText(/\/discounts/, async (msg) => {
    const chatId = msg.chat.id;
    
    const loadingMsg = await bot.sendMessage(chatId, 'Поиск товаров со скидками...');
    
    try {
        const products = await parser.findDiscountedProducts();
        const productsText = formatProductsText(products);
        
        await safeEditMessage(
            chatId,
            loadingMsg.message_id,
            `Товары со скидками:\n\n${productsText}\n\nОбновлено: ${new Date().toLocaleString('ru-RU')}`,
            createProductsKeyboard(products, 'all', 0)
        );
    } catch (error) {
        await safeEditMessage(
            chatId,
            loadingMsg.message_id,
            'Ошибка поиска скидок. Попробуйте позже.'
        );
    }
});

// Обработчик callback запросов
bot.on('callback_query', async (callbackQuery) => {
    const chatId = callbackQuery.message.chat.id;
    const messageId = callbackQuery.message.message_id;
    const data = callbackQuery.data;
    
    try {
        await bot.answerCallbackQuery(callbackQuery.id);
        
        if (data === 'main_menu') {
            await safeEditMessage(
                chatId,
                messageId,
                'Главное меню:',
                createMainKeyboard()
            );
        }
        else if (data === 'show_categories') {
            await safeEditMessage(
                chatId,
                messageId,
                'Загрузка категорий...'
            );
            
            const categories = await parser.getCategories();
            await safeEditMessage(
                chatId,
                messageId,
                'Выберите категорию:',
                createCategoriesKeyboard(categories)
            );
        }
        else if (data === 'show_discounts') {
            await safeEditMessage(
                chatId,
                messageId,
                'Поиск товаров со скидками...'
            );
            
            const products = await parser.findDiscountedProducts();
            const productsText = formatProductsText(products);
            
            await safeEditMessage(
                chatId,
                messageId,
                `Товары со скидками:\n\n${productsText}`,
                createProductsKeyboard(products, 'all', 0)
            );
        }
        else if (data.startsWith('category_')) {
            const categoryId = data.replace('category_', '');
            const categories = await parser.getCategories();
            const category = categories.find(cat => cat.id === categoryId);
            
            await safeEditMessage(
                chatId,
                messageId,
                `Поиск скидок в категории: ${category?.name || 'Категория'}...`
            );
            
            const products = await parser.findDiscountedProducts(categoryId);
            const productsText = formatProductsText(products);
            
            await safeEditMessage(
                chatId,
                messageId,
                `Скидки в категории "${category?.name || 'Категория'}":\n\n${productsText}`,
                createProductsKeyboard(products, categoryId, 0)
            );
        }
        else if (data.startsWith('page_')) {
            const [_, category, page] = data.split('_');
            const pageNum = parseInt(page);
            
            await safeEditMessage(
                chatId,
                messageId,
                `Загрузка страницы ${pageNum + 1}...`
            );
            
            const products = await parser.findDiscountedProducts(category === 'all' ? null : category, pageNum + 1);
            const productsText = formatProductsText(products);
            
            await safeEditMessage(
                chatId,
                messageId,
                `Товары со скидками (страница ${pageNum + 1}):\n\n${productsText}`,
                createProductsKeyboard(products, category, pageNum)
            );
        }
        else if (data === 'show_help') {
            const helpText = `Помощь по боту

Команды:
/start - Главное меню
/categories - Список категорий
/discounts - Товары со скидками

Как использовать:
1. Выберите категорию для просмотра скидок
2. Нажмите на кнопку товара для перехода на Wildberries
3. Используйте навигацию для просмотра больше товаров

Бот парсит актуальные данные с сайта Wildberries.`;
            
            await safeEditMessage(
                chatId,
                messageId,
                helpText,
                createMainKeyboard()
            );
        }
        
    } catch (error) {
        console.error('Callback error:', error.message);
        try {
            await bot.sendMessage(chatId, 'Произошла ошибка. Попробуйте еще раз.');
        } catch (e) {
            console.error('Failed to send error message:', e);
        }
    }
});

// Обработка обычных сообщений
bot.on('message', (msg) => {
    if (!msg.text.startsWith('/')) {
        bot.sendMessage(msg.chat.id, 'Используйте команды или кнопки для работы с ботом.', createMainKeyboard());
    }
});

// Обработка ошибок
bot.on('error', (error) => {
    console.error('Bot error:', error.message);
});

bot.on('polling_error', (error) => {
    console.error('Polling error:', error.message);
});

process.on('uncaughtException', (error) => {
    console.error('Uncaught exception:', error);
});

process.on('unhandledRejection', (reason, promise) => {
    console.error('Unhandled rejection:', reason);
});

console.log('Bot started successfully');
console.log('Features:');
console.log('- Wildberries discount monitoring');
console.log('- Category navigation');
console.log('- Direct product links');
console.log('- Real-time parsing');
