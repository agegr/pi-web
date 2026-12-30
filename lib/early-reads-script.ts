import { SESSION_UI_STATE_URL } from "./early-reads";
import { sessionViewReadUrl } from "./session-view-prefetch";
import { TAB_OPEN_STORAGE_KEY } from "./tab-session";

/** In the document before the page's scripts; lib/early-reads.ts hands out what it asked for. */
const ID = "SESSION_ID";
/** `getInitialNavigation()` and `withTabOpen()` in short: a `?cwd=` opens no session, `?session=` goes before the tab's memory. */
export const EARLY_READS_SCRIPT = `(function(){try{var q=new URLSearchParams(location.search),s=null,a={};if(!(q.get("cwd")||"").trim()){s=q.get("session");if(!s){try{var o=JSON.parse(sessionStorage.getItem(${JSON.stringify(TAB_OPEN_STORAGE_KEY)}));if(o&&o.kind==="session")s=o.sessionId}catch(e){}}}`
  + `function r(u){var p=fetch(u,{cache:"no-store"});p.catch(function(){});a[u]=p}`
  + `if(typeof s==="string"&&s)r(${JSON.stringify(sessionViewReadUrl(ID, true))}.replace(${JSON.stringify(ID)},encodeURIComponent(s)));`
  + `r(${JSON.stringify(SESSION_UI_STATE_URL)});window.__piWebEarlyReads={at:Date.now(),answers:a}}catch(e){}})();`;
