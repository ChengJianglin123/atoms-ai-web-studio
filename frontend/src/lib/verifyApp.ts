/** Runs generated demo HTML in a hidden sandbox and checks it really renders and works. */
export interface VerifyResult { ok: boolean; error: string; visible?: number; controls?: number; changed?: boolean }

const PROBE = `<script>(function(){var errs=[];
window.addEventListener('error',function(e){if(e instanceof ErrorEvent){errs.push(String(e.message||'脚本错误'));}else if(e.target&&e.target.tagName==='SCRIPT'){errs.push('脚本加载失败：'+(e.target.src||''));}},true);
window.addEventListener('unhandledrejection',function(e){errs.push('未处理的异步异常：'+String((e.reason&&e.reason.message)||e.reason));});
window.alert=function(){};window.confirm=function(){return true;};window.prompt=function(){return '';};
function vis(el){var r=el.getBoundingClientRect();var s=getComputedStyle(el);return r.width>2&&r.height>2&&s.visibility!=='hidden'&&s.display!=='none'&&Number(s.opacity)>0.05;}
function snap(){return document.body?document.body.innerHTML.length+'|'+document.body.innerText:'';}
function run(){var b=document.body;if(!b){return report(0,0,false);}
var visible=Array.prototype.filter.call(b.querySelectorAll('*'),vis).length;
var ctrls=Array.prototype.filter.call(b.querySelectorAll('button,input,select,textarea,a[href],canvas,[onclick],[role=button],[tabindex]'),vis);
var before=snap();var changed=false;var mo=new MutationObserver(function(){changed=true;});mo.observe(b,{subtree:true,childList:true,attributes:true,characterData:true});
var cv=b.querySelector('canvas');var cvBefore=cv?cv.toDataURL():'';
ctrls.filter(function(e){return /^(BUTTON|A|DIV|SPAN|LI)$/.test(e.tagName)||e.getAttribute('role')==='button';}).slice(0,4).forEach(function(e){try{if(e.tagName==='A')return;e.click();}catch(x){errs.push(String(x&&x.message||x));}});
['ArrowLeft','ArrowUp','ArrowRight','ArrowDown',' ','Enter'].forEach(function(k){[document,window,document.activeElement||b].forEach(function(t){t.dispatchEvent(new KeyboardEvent('keydown',{key:k,code:k,bubbles:true}));});});
var inp=ctrls.filter(function(e){return e.tagName==='INPUT'||e.tagName==='TEXTAREA';})[0];if(inp){inp.value='测试';inp.dispatchEvent(new Event('input',{bubbles:true}));}
setTimeout(function(){mo.disconnect();if(cv&&cv.toDataURL()!==cvBefore)changed=true;if(snap()!==before)changed=true;report(visible,ctrls.length,changed);},900);}
function report(visible,controls,changed){parent.postMessage({__atomsProbe:1,errs:errs.slice(0,5),visible:visible,controls:controls,changed:changed},'*');}
window.addEventListener('load',function(){setTimeout(run,1500);});})();</script>`;

const inject = (html: string) => (/<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + PROBE) : PROBE + html);

export interface SelfCase { name: string; code: string }

interface Helper {
  click: (t: string) => Promise<void>; type: (t: string, v: string) => Promise<void>; key: (k: string) => Promise<void>;
  wait: (ms: number) => Promise<void>; text: () => string; q: (s: string) => Element | null; qa: (s: string) => Element[];
  assert: (c: unknown, msg: string) => void;
  until: (cond: () => unknown, ms: number, msg: string) => Promise<void>;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function loadFrame(html: string): Promise<{ frame: HTMLIFrameElement; errs: string[] }> {
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-same-origin allow-modals');
    frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:1280px;height:800px;opacity:0;pointer-events:none;border:0';
    const errs: string[] = [];
    const t = window.setTimeout(() => { frame.remove(); reject(new Error('页面加载超时')); }, 15000);
    frame.onload = () => {
      window.clearTimeout(t);
      const w = frame.contentWindow as Window & typeof globalThis;
      w.addEventListener('error', (e) => errs.push(String((e as ErrorEvent).message || '脚本错误')));
      w.alert = () => undefined; w.confirm = () => true; w.prompt = () => '';
      setTimeout(() => resolve({ frame, errs }), 800);
    };
    frame.srcdoc = html;
    document.body.appendChild(frame);
  });
}

function helper(doc: Document): Helper {
  const find = (t: string): HTMLElement | null => {
    try { const el = doc.querySelector<HTMLElement>(t); if (el) return el; } catch { /* 不是选择器，按文字查找 */ }
    const all = Array.from(doc.querySelectorAll<HTMLElement>('button,a,input,select,textarea,[role=button],[onclick],label,li,div,span,td'));
    return all.find((e) => (e.innerText || (e as HTMLInputElement).value || e.getAttribute('placeholder') || '').trim() === t)
      || all.find((e) => e.children.length === 0 && (e.innerText || '').includes(t))
      || all.find((e) => (e.innerText || e.getAttribute('placeholder') || '').includes(t)) || null;
  };
  const must = (t: string) => { const el = find(t); if (!el) throw new Error(`找不到元素「${t}」`); return el; };
  return {
    click: async (t) => { must(t).click(); await sleep(250); },
    type: async (t, v) => {
      const el = must(t) as HTMLInputElement;
      const proto = Object.getPrototypeOf(el); const set = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (set) set.call(el, v); else el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(150);
    },
    key: async (k) => {
      for (const tgt of [doc.activeElement || doc.body, doc, doc.defaultView!]) {
        tgt.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true }));
      }
      doc.dispatchEvent(new KeyboardEvent('keyup', { key: k, code: k, bubbles: true }));
      await sleep(200);
    },
    wait: sleep,
    text: () => doc.body?.innerText || '',
    q: (s) => doc.querySelector(s),
    qa: (s) => Array.from(doc.querySelectorAll(s)),
    assert: (c, msg) => { if (!c) throw new Error(msg); },
    until: async (cond, ms, msg) => {
      const end = Date.now() + Math.min(ms || 3000, 8000);
      for (;;) {
        try { if (cond()) return; } catch { /* 条件暂不可求值，继续等待 */ }
        if (Date.now() > end) throw new Error(msg);
        await sleep(100);
      }
    },
  };
}

/** Runs AI-written self-test cases, each on a freshly loaded copy of the app. */
export async function runSelfTest(html: string, cases: SelfCase[]): Promise<VerifyResult> {
  if (!cases.length) return { ok: false, error: 'AI 未生成自测用例' };
  const AsyncFn = Object.getPrototypeOf(async () => undefined).constructor as new (a: string, b: string) => (h: Helper) => Promise<void>;
  const fails: string[] = [];
  for (const c of cases) {
    let frame: HTMLIFrameElement | undefined;
    try {
      const loaded = await loadFrame(html); frame = loaded.frame;
      const fn = new AsyncFn('h', c.code);
      await Promise.race([fn(helper(frame.contentDocument!)), sleep(20000).then(() => { throw new Error('用例执行超时'); })]);
      if (loaded.errs.length) throw new Error(`运行时报错：${loaded.errs[0]}`);
    } catch (e) {
      fails.push(`「${c.name}」${e instanceof Error ? e.message : String(e)}`);
    } finally { frame?.remove(); }
  }
  return fails.length
    ? { ok: false, error: `AI 自测 ${cases.length - fails.length}/${cases.length} 通过，未通过：${fails.join('；')}` }
    : { ok: true, error: '' };
}

export function verifyApp(html: string, timeoutMs = 15000): Promise<VerifyResult> {
  return new Promise((resolve) => {
    if (!html.trim()) { resolve({ ok: false, error: '测试应用内容为空' }); return; }
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-same-origin allow-modals');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:1280px;height:800px;opacity:0;pointer-events:none;border:0';
    let timer = 0;
    const done = (r: VerifyResult) => { window.clearTimeout(timer); window.removeEventListener('message', onMsg); frame.remove(); resolve(r); };
    const onMsg = (e: MessageEvent) => {
      if (e.source !== frame.contentWindow || !e.data?.__atomsProbe) return;
      const { errs, visible, controls, changed } = e.data as { errs: string[]; visible: number; controls: number; changed: boolean };
      const m = { visible, controls, changed };
      if (errs.length) done({ ok: false, error: `运行时报错：${errs.join('；')}`, ...m });
      else if (visible < 15 || controls < 1) done({ ok: false, error: `页面几乎没有内容（可见元素 ${visible} 个、可操作控件 ${controls} 个），未渲染出完整界面`, ...m });
      else if (!changed) done({ ok: false, error: '点击按钮和按键后界面没有任何响应，交互逻辑未生效', ...m });
      else done({ ok: true, error: '', ...m });
    };
    window.addEventListener('message', onMsg);
    timer = window.setTimeout(() => done({ ok: false, error: '页面加载超时，未能完成渲染' }), timeoutMs);
    frame.srcdoc = inject(html);
    document.body.appendChild(frame);
  });
}
