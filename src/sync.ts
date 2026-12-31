import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { WcClient, pool, imageExt, IMAGE_EXTS } from "./client.js";
import { Store, upsertCircle, setMeta, saveJson, getMeta } from "./store.js";

export interface SyncOptions {
  days?: number[];
  circles?: boolean; // 全サークル（配置+詳細JSON経由・トライアル制限後も有効）
  favorites?: boolean;
  maps?: boolean;
  tiles?: boolean;
  cuts?: boolean;
  concurrency?: number;
  log?: (msg: string) => void;
}

const HALLS = ["e123", "e7", "s12", "w12"];
const CUT_RETRIES = 2;

export async function syncMaps(client: WcClient, store: Store, log: (m: string) => void) {
  const pIns = store.db.prepare("INSERT OR REPLACE INTO placements (day,hall,space,wid,circle_id) VALUES (?,?,?,?,?)");
  const cIns = store.db.prepare("INSERT OR REPLACE INTO mapcells (hall,x,y,space,is_label,direction,dirbase) VALUES (?,?,?,?,?,?,?)");
  for (const hall of HALLS) {
    const excel = await client.getMapDataFromExcel(hall);
    saveJson(store.dir, `mapdata/excel_${hall}.json`, excel);
    for (const cell of excel.mapcsv) {
      cIns.run(hall, cell.locate[0], cell.locate[1], cell.space, cell.isLocationLabel ? 1 : 0, cell.direction ?? null, cell.dirbase ?? null);
    }
    for (const day of [1, 2, 3]) {
      const m = await client.getMapping2(`Day${day}`, hall);
      saveJson(store.dir, `mapdata/Day${day}_${hall}.json`, m);
      for (const [space, v] of Object.entries<any>(m)) pIns.run(`Day${day}`, hall, space, v.wid, v.id);
    }
    log(`mapdata ${hall} done`);
  }
  try {
    saveJson(store.dir, "mapdata/genre_position2.json", await client.getGenrePosition2());
  } catch {}
}

/** 配置データから wid を集めて DetailJson で全サークル取得（/Circle/List 不要・制限後も有効） */
export async function syncCircles(client: WcClient, store: Store, days: number[], conc: number, log: (m: string) => void) {
  const wids = new Set<number>();
  const dayFilter = new Set(days.map((d) => `Day${d}`));
  for (const r of store.db.prepare("SELECT DISTINCT wid, day FROM placements").all() as any[]) {
    if (dayFilter.has(r.day)) wids.add(r.wid);
  }
  const have = new Set((store.db.prepare("SELECT id FROM circles").all() as any[]).map((r) => r.id));
  const todo = [...wids].filter((i) => !have.has(i));
  log(`circles: ${todo.length} to fetch (${have.size} already stored)`);
  let done = 0, fail = 0;
  const tx = store.db.transaction((rows: any[]) => {
    for (const c of rows) upsertCircle(store, c);
  });
  const buf: any[] = [];
  await pool(todo, conc, async (wid) => {
    try {
      const d = await client.circleDetail(wid);
      if (d && d.Id) buf.push(d);
      else fail++;
    } catch {
      fail++;
    }
    if (buf.length >= 200) tx(buf.splice(0));
    if (++done % 500 === 0) log(`circles: ${done}/${todo.length} (fail ${fail})`);
  });
  if (buf.length) tx(buf.splice(0));
  log(`circles done: ${wids.size - todo.length + todo.length - fail} stored, ${fail} failed`);
}

export async function syncFavorites(client: WcClient, store: Store, log: (m: string) => void) {
  const ins = store.db.prepare("INSERT OR REPLACE INTO favorites (id,color,memo,raw) VALUES (?,?,?,?)");
  let page = 0;
  const seen = new Set<number>();
  while (page < 50) {
    page++;
    let model: any;
    try {
      model = await client.favoritesPage(page);
    } catch (e) {
      log(`favorites p${page}: ${e}`);
      break;
    }
    const list = model.Circles || model.Favorites || [];
    let added = 0;
    for (const c of list) {
      const id = c.Id ?? c.WebId;
      if (id && !seen.has(id)) {
        seen.add(id);
        ins.run(id, c.Favorite?.Color ?? null, c.Favorite?.Memo ?? null, JSON.stringify(c));
        added++;
      }
    }
    if (added === 0) break; // サーバが同じページを返し続ける場合の停止
  }
  log(`favorites: ${seen.size}`);
  setMeta(store, "favorites_count", String(seen.size));
}

export async function syncTiles(client: WcClient, store: Store, days: number[], conc: number, log: (m: string) => void) {
  const jobs: { rel: string; path: string }[] = [];
  for (const day of days) {
    for (const hall of HALLS) {
      const excel = JSON.parse(readFileSync(join(store.dir, `mapdata/excel_${hall}.json`), "utf8"));
      const ms = excel.minimapSettings?.[0] ?? excel.minimapSettings;
      const cols = Math.ceil((ms?.BigmapWidth ?? 0) / 512);
      const rows = Math.ceil((ms?.BigmapHeight ?? 0) / 512);
      const dir = join(store.dir, `map/Day${day}_${hall}`);
      mkdirSync(dir, { recursive: true });
      for (let x = 0; x < cols; x++)
        for (let y = 0; y < rows; y++) {
          const path = join(dir, `${x}-${y}.png`);
          if (!existsSync(path)) jobs.push({ rel: `${ms.TableSize}/Day${day}-${hall}/${x}-${y}.png`, path });
        }
    }
  }
  log(`tiles: ${jobs.length} to download`);
  if (!jobs.length) return;

  const run = async (targets: typeof jobs) => {
    const { baseUrl, query } = await client.mapTileSas();
    const failed: typeof jobs = [];
    let done = 0;
    await pool(targets, conc, async (j) => {
      try {
        const buf = await client.download(baseUrl + j.rel + query);
        if (!imageExt(buf)) throw new Error("not an image");
        await writeFile(j.path, buf);
      } catch {
        failed.push(j);
      }
      if (++done % 200 === 0) log(`tiles: ${done}/${targets.length}`);
    });
    return failed;
  };

  let failed = await run(jobs);
  if (failed.length) {
    log(`tiles: retrying ${failed.length} with new SAS`);
    try {
      failed = await run(failed);
    } catch (e) {
      log(`tiles retry: ${e}`);
    }
  }
  log(`tiles done: ${jobs.length - failed.length} saved, ${failed.length} failed`);
  if (failed.length) log(`tiles failed: ${failed.map((j) => j.rel).join(", ")}`);
}

export function findCut(store: Store, wid: number): string | null {
  return IMAGE_EXTS.map((ext) => resolve(store.dir, `cut/${wid}.${ext}`)).find((p) => existsSync(p)) ?? null;
}

function cutUrl(row: any): string | null {
  const pick = (json: string | null) => (JSON.parse(json || "[]") as (string | null)[]).find(Boolean);
  return pick(row.web_circle_cut_urls) ?? pick(row.circle_cut_urls) ?? null;
}

async function downloadCut(client: WcClient, url: string): Promise<Buffer> {
  for (let retry = 0; ; retry++) {
    try {
      return await client.downloadCut(url);
    } catch (e) {
      if (retry >= CUT_RETRIES) throw e;
      await sleep(500 * (retry + 1));
    }
  }
}

/** circles の1行からカット画像を保存してパスを返す（保存済みならそのパス） */
export async function saveCut(client: WcClient, store: Store, row: any): Promise<string> {
  const cached = findCut(store, row.id);
  if (cached) return cached;
  const url = cutUrl(row);
  if (!url) throw new Error(`cut ${row.id}: no image url`);
  const buf = await downloadCut(client, url);
  const ext = imageExt(buf);
  if (!ext) throw new Error(`cut ${row.id}: not an image (session expired?)`);
  const path = resolve(store.dir, `cut/${row.id}.${ext}`);
  await writeFile(path, buf);
  return path;
}

export async function syncCuts(client: WcClient, store: Store, conc: number, log: (m: string) => void) {
  const rows = store.db.prepare("SELECT id, web_circle_cut_urls, circle_cut_urls FROM circles").all() as any[];
  const jobs = rows.filter((r) => cutUrl(r) && !findCut(store, r.id));
  log(`cuts: ${jobs.length} to download`);
  let done = 0;
  const failed: { id: number; error: string }[] = [];
  await pool(jobs, conc, async (r) => {
    try {
      await saveCut(client, store, r);
    } catch (e) {
      failed.push({ id: r.id, error: String(e) });
    }
    if (++done % 500 === 0) log(`cuts: ${done}/${jobs.length} (fail ${failed.length})`);
  });
  log(`cuts done: ${jobs.length - failed.length} saved, ${failed.length} failed`);
  if (failed.length) log(`cuts failed: ${failed.map((f) => f.id).join(", ")} (例: ${failed[0].error})`);
}

export async function sync(client: WcClient, store: Store, opt: SyncOptions = {}) {
  const log = opt.log ?? ((m: string) => console.log(m));
  const days = opt.days ?? [1, 2, 3];
  const conc = opt.concurrency ?? 6;
  const doMaps = opt.maps !== false || opt.circles !== false || opt.tiles;

  if (doMaps) await syncMaps(client, store, log);
  if (opt.circles !== false) await syncCircles(client, store, days, conc, log);
  if (opt.favorites) await syncFavorites(client, store, log);
  if (opt.tiles) await syncTiles(client, store, days, conc, log);
  if (opt.cuts) await syncCuts(client, store, conc, log);

  setMeta(store, "last_sync", new Date().toISOString());
}

export function stats(store: Store) {
  const q = (s: string) => (store.db.prepare(s).get() as any)?.n ?? 0;
  return {
    circles: q("SELECT COUNT(*) n FROM circles"),
    favorites: q("SELECT COUNT(*) n FROM favorites"),
    placements: q("SELECT COUNT(*) n FROM placements"),
    mapcells: q("SELECT COUNT(*) n FROM mapcells"),
    last_sync: getMeta(store, "last_sync"),
    by_day: store.db.prepare("SELECT day, COUNT(*) n FROM circles GROUP BY day").all(),
  };
}
