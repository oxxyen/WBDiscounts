// scrapers/wildberries.js
const axios = require('axios');
const cheerio = require('cheerio');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
async function fetch(url, delayMs=0){
  if(delayMs) await new Promise(r=>setTimeout(r,delayMs));
  const res = await axios.get(url, { headers: { 'User-Agent': UA, 'Accept-Language':'ru-RU' }, timeout:20000 });
  return res.data;
}

function cleanPrice(s){ if(!s) return null; return String(s).replace(/\s+/g,' ').trim(); }

async function getCategories(){
  try{
    const html = await fetch('https://www.wildberries.ru/catalog', 400);
    const $ = cheerio.load(html);
    const cats = [];
    $('a.menu-catalog__link, .left-menu a').each((i,el)=>{
      if(cats.length>=40) return false;
      const name = $(el).text().trim();
      const href = $(el).attr('href');
      if(!name || !href) return;
      const idMatch = href.match(/\/catalog\/([^\/]+)\/?/);
      const id = idMatch ? idMatch[1] : href;
      cats.push({ id, name, url: href.startsWith('http')?href:`https://www.wildberries.ru${href}` });
    });
    return cats.length?cats:[{id:'discounts',name:'Скидки',url:'https://www.wildberries.ru/catalog/discounts'}];
  }catch(e){ console.error('WB cats err',e.message); return [{id:'discounts',name:'Скидки',url:'https://www.wildberries.ru/catalog/discounts'}]; }
}

async function parseProducts(categoryId=null, page=1, pageSize=50, delayMs=600){
  try{
    const url = (categoryId && categoryId!=='all')? `https://www.wildberries.ru/catalog/${categoryId}/discount?page=${page}` : `https://www.wildberries.ru/catalog/discounts?page=${page}`;
    const html = await fetch(url, delayMs);
    const $ = cheerio.load(html);
    const products = [];
    // look for data-nm-id cards
    $('[data-nm-id]').each((i,el)=>{
      if(products.length>=pageSize) return false;
      const $el = $(el);
      const id = $el.attr('data-nm-id');
      const name = $el.find('.product-card__name').text().trim() || $el.find('a').attr('title') || '';
      let price = $el.find('.lower-price').first().text().trim() || $el.find('.price-commission__current-price').first().text().trim();
      let oldPrice = $el.find('.price-commission__old-price').first().text().trim() || $el.find('.old-price').first().text().trim();
      let image = $el.find('img').attr('src') || $el.find('img').attr('data-src') || null;
      if(image && image.startsWith('//')) image = 'https:' + image;
      let href = $el.find('a').attr('href') || '';
      if(href && href.startsWith('/')) href = 'https://www.wildberries.ru' + href;
      const brand = $el.find('.product-card__brand').text().trim() || '';
      let discount = '';
      try{
        const oN = parseInt((oldPrice||'').replace(/\D/g,''))||0;
        const pN = parseInt((price||'').replace(/\D/g,''))||0;
        if(oN && pN && oN>pN) discount = `-${Math.round((1 - pN/oN)*100)}%`;
      }catch(e){}
      const description = $el.find('.product-card__desc').text().trim() || '';
      products.push({
        platform:'wildberries', id, name: name||`WB ${id}`, price: cleanPrice(price)||null, oldPrice: cleanPrice(oldPrice)||'', discount, brand, url: href || `https://www.wildberries.ru/catalog/${id}`, image, description
      });
    });

    // fallback to search for .product-card if none found
    if(products.length===0){
      $('.product-card').each((i,el)=>{
        if(products.length>=pageSize) return false;
        const $el = $(el);
        const name = $el.find('.product-card__name').text().trim();
        const href = $el.find('a').attr('href') || '';
        const idM = href.match(/\/(\d+)(?:\/|$)/);
        const id = idM? idM[1] : `wb_${i}_${Date.now()}`;
        const price = $el.find('.lower-price').text().trim();
        const oldPrice = $el.find('.old-price').text().trim();
        let image = $el.find('img').attr('src') || $el.find('img').attr('data-src') || null;
        if(image && image.startsWith('//')) image = 'https:' + image;
        products.push({ platform:'wildberries', id, name: name||`WB ${id}`, price: cleanPrice(price)||null, oldPrice: cleanPrice(oldPrice)||'', discount:'', brand:'', url: href? (href.startsWith('http')?href:`https://www.wildberries.ru${href}`) : `https://www.wildberries.ru/catalog/${id}`, image, description:'' });
      });
    }

    return products.slice(0,pageSize);
  }catch(e){ console.error('WB parse err', e.message); return []; }
}

module.exports = { getCategories, parseProducts };
