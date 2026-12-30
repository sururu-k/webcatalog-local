import Database from "better-sqlite3";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface Store {
  db: Database.Database;
  dir: string;
}

export function openStore(dataDir: string): Store {
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(join(dataDir, "map"), { recursive: true });
  mkdirSync(join(dataDir, "cut"), { recursive: true });
  const db = new Database(join(dataDir, "webcatalog.db"));
  db.pragma("journal_mode = WAL");
  db.exec(`
CREATE TABLE IF NOT EXISTS circles (
  id INTEGER PRIMARY KEY,          -- WebId
  circle_id INTEGER,
  name TEXT, author TEXT,
  day TEXT, hall TEXT, block TEXT, space TEXT, haichi TEXT,
  is2sp INTEGER, genre TEXT,
  description TEXT,
  twitter TEXT, pixiv TEXT, niconico TEXT, website TEXT, clipstudio TEXT,
  can_cashless INTEGER, cashless_types TEXT,
  is_new INTEGER, is_online_books INTEGER,
  circle_cut_urls TEXT, web_circle_cut_urls TEXT, book_image TEXT,
  raw TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_circles_dayhall ON circles(day, hall);
CREATE INDEX IF NOT EXISTS idx_circles_genre ON circles(genre);
CREATE TABLE IF NOT EXISTS details (
  id INTEGER PRIMARY KEY,          -- WebId
  fetched_at TEXT,
  raw TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS favorites (
  id INTEGER PRIMARY KEY,          -- WebId
  color TEXT, memo TEXT,
  raw TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS placements (
  day TEXT, hall TEXT, space TEXT,
  wid INTEGER, circle_id INTEGER,
  PRIMARY KEY (day, hall, space)
);
CREATE TABLE IF NOT EXISTS mapcells (
  hall TEXT, x INTEGER, y INTEGER, space TEXT,
  is_label INTEGER, direction INTEGER, dirbase TEXT,
  PRIMARY KEY (hall, x, y)
);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
`);
  return { db, dir: dataDir };
}

export function upsertCircle(store: Store, c: any) {
  const st = store.db.prepare(`INSERT OR REPLACE INTO circles
    (id,circle_id,name,author,day,hall,block,space,haichi,is2sp,genre,description,
     twitter,pixiv,niconico,website,clipstudio,can_cashless,cashless_types,
     is_new,is_online_books,circle_cut_urls,web_circle_cut_urls,book_image,raw)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  st.run(
    c.Id, c.CircleId ?? null, c.Name ?? "", c.Author ?? "",
    c.Day ?? "", c.Hall ?? "", c.Block ?? "", c.Space ?? "", c.HaichiStr ?? "",
    c.Is2SP ? 1 : 0, c.Genre ?? "", c.Description ?? "",
    c.TwitterUrl ?? "", c.PixivUrl ?? "", c.NiconicoUrl ?? "", c.WebSite ?? "", c.ClipstudioUrl ?? "",
    c.CanCashless ? 1 : 0, c.CashlessTypes ?? "",
    c.IsNew ? 1 : 0, c.IsOnlineBooksRegistered ? 1 : 0,
    JSON.stringify(c.CircleCutUrls ?? []), JSON.stringify(c.WebCircleCutUrls ?? []),
    c.BookImage ? JSON.stringify(c.BookImage) : null,
    JSON.stringify(c),
  );
}

export function setMeta(store: Store, k: string, v: string) {
  store.db.prepare("INSERT OR REPLACE INTO meta (k,v) VALUES (?,?)").run(k, v);
}
export function getMeta(store: Store, k: string): string | null {
  const r = store.db.prepare("SELECT v FROM meta WHERE k=?").get(k) as any;
  return r?.v ?? null;
}

export function saveJson(dir: string, rel: string, data: any) {
  const p = join(dir, rel);
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, JSON.stringify(data));
}
