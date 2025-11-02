// db.js
const sqlite3 = require('sqlite3').verbose();
const fs = require('fs');
const path = require('path');

const DB_PATH = process.env.DB_PATH || path.resolve(__dirname, './data/deals.db');
const dir = path.dirname(DB_PATH);
if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

const db = new sqlite3.Database(DB_PATH);

// init tables
db.serialize(() => {
  db.run(`CREATE TABLE IF NOT EXISTS cache (
    key TEXT PRIMARY KEY,
    json TEXT,
    ts INTEGER
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS favorites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id TEXT NOT NULL,
    platform TEXT NOT NULL,
    product_id TEXT NOT NULL,
    name TEXT,
    url TEXT,
    image TEXT,
    last_price TEXT,
    created_at INTEGER
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS price_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    favorite_id INTEGER,
    old_price TEXT,
    new_price TEXT,
    checked_at INTEGER
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS user_prefs (
    chat_id TEXT PRIMARY KEY,
    min_discount INTEGER DEFAULT ${parseInt(process.env.MIN_DISCOUNT_DEFAULT||30,10)}
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS daily_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id TEXT NOT NULL,
    platform TEXT,    -- 'wildberries' | 'ozon' | NULL = both
    category TEXT,
    created_at INTEGER
  )`);
});

// helpers
function getCache(key){ return new Promise((res,rej)=> db.get('SELECT json,ts FROM cache WHERE key=?',[key], (e,row)=> e?rej(e):res(row?{data:JSON.parse(row.json),ts:row.ts}:null))); }
function setCache(key,data){ return new Promise((res,rej)=> { const json=JSON.stringify(data); const ts=Date.now(); db.run(`INSERT INTO cache(key,json,ts) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET json=excluded.json,ts=excluded.ts`, [key,json,ts], function(err){ if(err) return rej(err); res(true); }); }); }

function addFavorite(obj){ return new Promise((res,rej)=>{ const ts=Date.now(); db.run(`INSERT INTO favorites(chat_id,platform,product_id,name,url,image,last_price,created_at) VALUES(?,?,?,?,?,?,?,?)`, [obj.chat_id,obj.platform,obj.product_id,obj.name,obj.url,obj.image,obj.last_price,ts], function(err){ if(err) return rej(err); res(this.lastID); }); }); }
function listFavorites(){ return new Promise((res,rej)=> db.all(`SELECT * FROM favorites`,[],(e,rows)=> e?rej(e):res(rows||[]))); }
function listFavoritesByUser(chatId){ return new Promise((res,rej)=> db.all(`SELECT * FROM favorites WHERE chat_id=?`,[chatId],(e,rows)=> e?rej(e):res(rows||[]))); }
function updateFavoritePrice(id,newPrice){ return new Promise((res,rej)=> db.run(`UPDATE favorites SET last_price=? WHERE id=?`,[newPrice,id], function(e){ if(e) return rej(e); res(this.changes); })); }
function insertPriceLog(favId,oldP,newP){ return new Promise((res,rej)=> db.run(`INSERT INTO price_log(favorite_id,old_price,new_price,checked_at) VALUES(?,?,?,?)`,[favId,oldP,newP,Date.now()], function(e){ if(e) return rej(e); res(this.lastID); })); }
function removeFavorite(chatId, favId){ return new Promise((res,rej)=> db.run(`DELETE FROM favorites WHERE id=? AND chat_id=?`,[favId,chatId], function(e){ if(e) return rej(e); res(this.changes); })); }

function getUserPref(chatId){ return new Promise((res,rej)=> db.get(`SELECT min_discount FROM user_prefs WHERE chat_id=?`,[chatId], (e,row)=> e?rej(e):res(row?row.min_discount:null))); }
function setUserPref(chatId,min){ return new Promise((res,rej)=> db.run(`INSERT INTO user_prefs(chat_id,min_discount) VALUES(?,?) ON CONFLICT(chat_id) DO UPDATE SET min_discount=excluded.min_discount`,[chatId,min], function(e){ if(e) return rej(e); res(true); })); }

function addDailySub(chatId, platform, category){ return new Promise((res,rej)=> db.run(`INSERT INTO daily_subscriptions(chat_id,platform,category,created_at) VALUES(?,?,?,?)`,[chatId,platform,category,Date.now()], function(e){ if(e) return rej(e); res(this.lastID); })); }
function listDailySubs(){ return new Promise((res,rej)=> db.all(`SELECT * FROM daily_subscriptions`,[],(e,rows)=> e?rej(e):res(rows||[]))); }

module.exports = {
  db, getCache, setCache,
  addFavorite, listFavorites, listFavoritesByUser, updateFavoritePrice, insertPriceLog, removeFavorite,
  getUserPref, setUserPref,
  addDailySub, listDailySubs
};
