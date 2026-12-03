// Free error tracking: uncaught errors from everyone's phones land in the client_errors table.
// Rate-limited and de-duplicated per page load so a loop can't flood the table.
import { BUILD } from "../config.js";

export function installErrorReporter(sb, who){
  if(typeof window==="undefined") return;
  const seen=new Set(); let sent=0;
  async function report(kind, message, stack){
    const msg=String(message||"").slice(0,500);
    const key=kind+"|"+msg;
    if(seen.has(key) || sent>=5) return;
    seen.add(key); sent++;
    try{
      await sb.from("client_errors").insert({
        kind, message:msg, stack:String(stack||"").slice(0,2000),
        page:location.pathname.split("/").pop()||"index.html", build:String(BUILD).slice(0,40),
        who:String(typeof who==="function" ? who() : who||"").slice(0,40),
        ua:navigator.userAgent.slice(0,200), online:navigator.onLine
      });
    }catch(e){}
  }
  window.addEventListener("error", e=>{
    if(e.message && /ResizeObserver loop/.test(e.message)) return;   // benign browser noise
    report("error", e.message, e.error && e.error.stack);
  });
  window.addEventListener("unhandledrejection", e=>{
    const r=e.reason;
    report("rejection", r && (r.message||r.toString()), r && r.stack);
  });
  return report;
}
