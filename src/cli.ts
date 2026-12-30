#!/usr/bin/env node
// wc-local CLI: sync / stats / search
import { loadConfig } from "./config.js";
import { openStore } from "./store.js";
import { WcClient } from "./client.js";
import { sync, stats } from "./sync.js";

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const flag = (name: string) => rest.includes(`--${name}`);
  const arg = (name: string) => {
    const i = rest.indexOf(`--${name}`);
    return i >= 0 ? rest[i + 1] : undefined;
  };

  const cfg = loadConfig();
  const store = openStore(cfg.dataDir);

  switch (cmd) {
    case "sync": {
      if (!cfg.aspxauth) {
        console.error("cookie未設定: config.json に {\"aspxauth\":\"...\"} を書くか WC_ASPXAUTH 環境変数を設定");
        process.exit(1);
      }
      const client = new WcClient(cfg);
      await sync(client, store, {
        days: arg("days") ? arg("days")!.split(",").map(Number) : undefined,
        circles: !flag("no-circles"),
        favorites: flag("favorites"),
        maps: !flag("no-maps"),
        tiles: flag("tiles"),
        cuts: flag("cuts"),
        concurrency: arg("conc") ? Number(arg("conc")) : undefined,
      });
      console.log(JSON.stringify(stats(store), null, 2));
      break;
    }
    case "stats":
      console.log(JSON.stringify(stats(store), null, 2));
      break;
    case "search": {
      const q = arg("q") ?? "";
      const rows = store.db
        .prepare(
          `SELECT id,name,author,day,hall,haichi,genre,substr(description,1,80) desc_head
           FROM circles WHERE name LIKE ? OR author LIKE ? OR description LIKE ?
           ORDER BY day,hall,block,space LIMIT ?`,
        )
        .all(`%${q}%`, `%${q}%`, `%${q}%`, Number(arg("limit") ?? 20));
      console.log(JSON.stringify(rows, null, 2));
      break;
    }
    default:
      console.log(`wc-local <command>
  sync [--days 2,3] [--no-circles] [--favorites] [--tiles] [--cuts] [--no-maps] [--conc N]
         ※サークル取得は配置データ+DetailJson経由のため3分トライアル制限後でも動く
  stats
  search --q <文字列> [--limit N]`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
