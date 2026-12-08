import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import JSZip from 'jszip';
import { Check, Code2, Monitor, Smartphone, Copy, Download, ExternalLink, Loader2, RefreshCw, Rocket, Save, Send } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { verifyApp } from '@/lib/verifyApp';
import { bundleApp } from '@/lib/bundleApp';
import FlowDiagram, { SIZE_LIMITS, SIZE_PRESETS, type Device } from '@/components/FlowDiagram';
import CosmosBackground from '@/components/CosmosBackground';
import UltimateLogo from '@/components/UltimateLogo';
import { api, BACKENDS, errMsg, FRONTENDS, type ChatMsg, type Job, type JobKind, type Project, type Question } from '@/lib/studio';

type Busy = '' | 'clarify' | 'design' | 'code';
const CODE_STEPS = ['生成 React + TypeScript 项目源码', '编译构建（React + TypeScript → 可运行页面）', '运行验证构建产物'];

export default function Studio() {
  const id = Number(useParams().id);
  const [p, setP] = useState<Project | null>(null);
  const [busy, setBusy] = useState<Busy>('');
  const [questions, setQuestions] = useState<Question[]>([]);
  const [answers, setAnswers] = useState<Record<number, string>>({});
  const [pending, setPending] = useState('');
  const [input, setInput] = useState('');
  const [fe, setFe] = useState(FRONTENDS[0].id);
  const [be, setBe] = useState(BACKENDS[0].id);
  const [step, setStep] = useState(0);
  const [error, setError] = useState('');
  const [view, setView] = useState<'app' | 'code'>('app');
  const [file, setFile] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [pubOpen, setPubOpen] = useState(false);
  const [frameKey, setFrameKey] = useState(0);
  const [device, setDevice] = useState<Device>('desktop');
  const [sizes, setSizes] = useState<Record<Device, { w: number; h: number }>>({ desktop: SIZE_PRESETS.desktop[1], mobile: SIZE_PRESETS.mobile[0] });
  const [customOpen, setCustomOpen] = useState(false);
  const vp = sizes[device];
  const setVp = (w: number, h: number) => {
    const [min, max] = SIZE_LIMITS[device];
    const cw = Math.min(max, Math.max(min, Math.round(w) || min));
    const ch = Math.min(device === 'desktop' ? 1600 : 1400, Math.max(device === 'desktop' ? 600 : 560, Math.round(h) || 0));
    setSizes((s) => ({ ...s, [device]: { w: cw, h: ch } }));
  };
  const presetKey = SIZE_PRESETS[device].findIndex((x) => x.w === vp.w && x.h === vp.h);
  const started = useRef(false);
  const [ready, setReady] = useState(false);

  const patch = useCallback(async (next: Partial<Project>, persist = true) => {
    setP((cur) => (cur ? { ...cur, ...next } : cur));
    if (persist) await api.update(id, next);
  }, [id]);

  const addMsg = (cur: Project, ...msgs: ChatMsg[]) => [...cur.messages, ...msgs];
  const reload = useCallback(async () => { setP(await api.get(id)); setDirty(false); setFrameKey((k) => k + 1); }, [id]);

  const poll = useCallback(async (job: Job): Promise<Job> => {
    let j = job;
    while (j.status === 'queued' || j.status === 'running') {
      await new Promise((r) => setTimeout(r, 3000));
      try { j = await api.getJob(j.id); } catch { /* 网络抖动时继续轮询 */ }
    }
    if (j.status === 'failed') throw new Error(j.error || '生成失败，请重试');
    return j;
  }, []);
  const runJob = useCallback(async (kind: JobKind, args: Record<string, string> = {}) => poll(await api.createJob(id, kind, args)), [id, poll]);

  const runDesign = useCallback(async (ans: string, instruction: string, existing?: Job) => {
    setBusy('design'); setError('');
    try { await (existing ? poll(existing) : runJob('design', { answers: ans, instruction })); await reload(); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(''); }
  }, [poll, runJob, reload]);

  const afterClarify = useCallback(async (job: Job) => {
    const qs = job.result?.questions || [];
    setPending(job.args.instruction || '');
    if (qs.length) { setQuestions(qs); setBusy(''); }
    else await runDesign('', job.args.instruction || '');
  }, [runDesign]);

  const runClarify = useCallback(async (instruction: string, existing?: Job) => {
    setBusy('clarify'); setError(''); setQuestions([]); setAnswers({}); setPending(instruction);
    try { await afterClarify(await (existing ? poll(existing) : runJob('clarify', { instruction }))); }
    catch (e) { setError(errMsg(e)); setBusy(''); }
  }, [afterClarify, poll, runJob]);

  const runCode = useCallback(async (instruction: string, existing?: Job, from: 'source' | 'ci' | 'verify' = 'source') => {
    setBusy('code'); setError('');
    let ins = instruction, fr = from, ex = existing;
    for (let retry = 0; ; retry++) {
      try {
        if (fr === 'source') { setStep(0); await (ex ? poll(ex) : runJob('source', { instruction: ins })); ex = undefined; fr = 'ci'; }
        if (fr === 'ci') {
          setStep(1);
          const src = await api.get(id);
          const html = await bundleApp(src.code_files, src.title);
          await api.update(id, { demo_html: html, code_version: (src.code_version || 0) + 1, stage: 'verifying' });
          await reload(); fr = 'verify';
        }
        setStep(2);
        const proj = await api.get(id);
        const r = await verifyApp(proj.demo_html);
        const v = await api.verify(id, r);
        await reload();
        if (!v.ok) throw new Error(`测试应用运行验证未通过：${v.error || r.error}`);
        setFile(0); setStep(3);
        break;
      } catch (e) {
        const msg = errMsg(e);
        if (retry >= 2) { setError(msg); break; }
        ex = undefined;
        const verifyFail = msg.startsWith('测试应用运行验证未通过'), ciFail = msg.startsWith('构建失败');
        if (verifyFail || ciFail) {
          toast.info(`检测到问题，正在第 ${retry + 1}/2 次自动修复…`);
          fr = 'source';
          ins = verifyFail ? `修复以下运行问题，保证页面加载后无报错并完整渲染出可操作界面：${msg}`
            : `修复以下编译构建失败问题（只能使用 react 与 react-dom，相对路径引用必须指向真实存在的文件和导出）：${msg.slice(-2000)}`;
        } else toast.info(`生成失败，正在第 ${retry + 1}/2 次重试…`);
      }
    }
    setBusy('');
  }, [id, poll, runJob, reload]);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      try {
        const proj = await api.get(id);
        setP(proj);
        const job = await api.latestJob(id);
        const active = job && (job.status === 'queued' || job.status === 'running');
        const ins = job?.args.instruction || '';
        if (job && active) {
          if (job.kind === 'clarify') runClarify(ins, job);
          else if (job.kind === 'design') runDesign('', ins, job);
          else if (job.kind === 'source') runCode(ins, job);
        } else if (proj.stage === 'stack') {
          setP({ ...proj, stage: 'design' }); await api.update(id, { stage: 'design' });
        } else if (proj.stage === 'ci' || (job?.status === 'done' && job.kind === 'source' && proj.stage === 'coding')) runCode('', undefined, 'ci');
        else if (proj.stage === 'verifying') runCode('', undefined, 'verify');
        else if (job?.status === 'done' && job.kind === 'clarify' && proj.stage === 'clarify') afterClarify(job);
        else if (job?.status === 'failed' && proj.stage !== 'testing') { setStep(0); setError(job.error); }
        else if (!job && proj.stage === 'clarify' && !proj.design) runClarify('');
      } catch (e) { setError(errMsg(e)); }
      finally { setReady(true); }
    })();
  }, [id, runClarify, runDesign, runCode, afterClarify]);

  const submitAnswers = async () => {
    if (!p) return;
    const ans = questions.map((q, i) => `${q.question}：${answers[i] || '由你决定'}`).join('\n');
    const cur = { ...p, messages: addMsg(p, { role: 'ai', content: `我需要确认：\n${questions.map((q) => '· ' + q.question).join('\n')}` }, { role: 'user', content: ans }) };
    setQuestions([]);
    await patch({ messages: cur.messages });
    await runDesign(ans, pending);
  };

  const sendDesignEdit = async () => {
    if (!p || !input.trim()) return;
    const text = input.trim(); setInput('');
    await patch({ messages: addMsg(p, { role: 'user', content: text }), stage: 'clarify' });
    await runClarify(text);
  };

  const startCode = async () => {
    if (!p) return;
    setBusy('code'); setError(''); setStep(0);
    await patch({ frontend_stack: 'React + TypeScript', backend_stack: '无（纯前端）', stage: 'coding' });
    await runCode('');
  };

  const sendCodeEdit = async () => {
    if (!p || !input.trim()) return;
    const text = input.trim(); setInput('');
    await patch({ messages: addMsg(p, { role: 'user', content: text }) });
    await runCode(text);
  };

  const save = async () => {
    if (!p) return;
    try { await api.update(id, { code_files: p.code_files, demo_html: p.demo_html, code_version: p.code_version, messages: p.messages }); setDirty(false); toast.success(`已保存 · 版本 v${p.code_version}`); }
    catch (e) { toast.error('保存失败', { description: errMsg(e) }); }
  };

  const publish = async () => {
    if (!p) return;
    try { if (dirty) await save(); const r = await api.publish(id); await patch({ slug: r.slug, published: true }, false); setPubOpen(true); }
    catch (e) { toast.error('发布失败', { description: errMsg(e) }); }
  };

  const download = async () => {
    if (!p) return;
    const zip = new JSZip();
    p.code_files.forEach((f) => zip.file(f.path, f.content));
    zip.file('demo/index.html', p.demo_html);
    const url = URL.createObjectURL(await zip.generateAsync({ type: 'blob' }));
    Object.assign(document.createElement('a'), { href: url, download: `${p.title || 'app'}.zip` }).click();
    URL.revokeObjectURL(url);
  };

  if (!p) return <Center>{error || <Loader2 className="h-6 w-6 animate-spin" />}</Center>;
  const pubUrl = `${window.location.origin}/p/${p.slug}`;

  // 页面4：技术栈选择
  if (p.stage === 'stack') return (
    <Shell p={p}>
      <div className="mx-auto my-10 max-w-4xl rounded-2xl border border-white/15 bg-[#0b0d1a]/75 px-6 py-10 backdrop-blur-md">
        <h1 className="text-3xl font-bold">选择技术栈</h1>
        <p className="mt-2 text-slate-400">为你的应用选择前端与后端语言</p>
        {[{ t: '前端', list: FRONTENDS, v: fe, set: setFe }, { t: '后端', list: BACKENDS, v: be, set: setBe }].map((g) => (
          <div key={g.t} className="mt-8">
            <h2 className="mb-3 font-semibold">{g.t}</h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {g.list.map((o) => (
                <button key={o.id} onClick={() => g.set(o.id)} className={`rounded-xl border p-4 text-left transition ${g.v === o.id ? 'border-amber-300 bg-amber-400/10' : 'border-white/10 bg-white/5 hover:border-white/30'}`}>
                  <div className="flex items-center justify-between font-medium">{o.id}{g.v === o.id && <Check className="h-4 w-4 text-amber-300" />}</div>
                  <div className="mt-1 text-sm text-slate-400">{o.desc}</div>
                </button>
              ))}
            </div>
          </div>
        ))}
        <div className="mt-10 flex justify-end gap-3">
          <Button variant="outline" className="!bg-transparent border-white/20 text-slate-200 hover:!bg-transparent" onClick={() => patch({ stage: 'design' })}>返回设计图</Button>
          <Button className="bg-gradient-to-r from-amber-400 to-fuchsia-500 font-semibold text-black hover:opacity-90" onClick={startCode}><Code2 className="mr-2 h-4 w-4" />生成代码</Button>
        </div>
      </div>
    </Shell>
  );

  // 页面5：代码生成中
  if (p.stage === 'coding' || p.stage === 'verifying' || p.stage === 'ci') return (
    <Shell p={p}>
      <div className="mx-auto mt-16 max-w-xl rounded-2xl border border-white/15 bg-[#0b0d1a]/75 p-8 backdrop-blur-md">
        <h1 className="text-2xl font-bold">{error ? '代码生成失败' : '正在生成代码'}</h1>
        <div className="mt-2 text-sm text-slate-400">{p.frontend_stack} / {p.backend_stack}</div>
        <div className="mt-6 h-2 overflow-hidden rounded bg-white/10"><div className="h-full bg-gradient-to-r from-amber-400 to-fuchsia-500 transition-all" style={{ width: `${(step / CODE_STEPS.length) * 100}%` }} /></div>
        <ul className="mt-6 space-y-3">
          {CODE_STEPS.map((s, i) => (
            <li key={s} className="flex items-center gap-3 text-sm">
              {i < step ? <Check className="h-4 w-4 text-emerald-400" /> : i === step && busy ? <Loader2 className="h-4 w-4 animate-spin text-indigo-300" /> : <span className="h-4 w-4 rounded-full border border-white/20" />}
              <span className={i <= step ? 'text-slate-100' : 'text-slate-500'}>{s}</span>
            </li>
          ))}
        </ul>
        <p className="mt-6 text-xs text-slate-500">完整代码生成通常需要 1~3 分钟，请不要关闭页面。</p>
        {error && <div className="mt-4 flex items-center justify-between gap-3 rounded bg-red-500/10 p-3 text-sm text-red-300"><pre className="max-h-64 flex-1 overflow-auto whitespace-pre-wrap font-sans">{error}</pre>
          <span className="flex shrink-0 gap-2">
<Button size="sm" className="bg-gradient-to-r from-amber-400 to-fuchsia-500 font-semibold text-black hover:opacity-90" disabled={!!busy}
              onClick={() => runCode(`修复以下问题，保证依赖可装、构建成功、页面加载后无报错并完整渲染出可操作界面：${error.slice(-2000)}`)}>自动修复</Button>
            <Button size="sm" variant="outline" className="border-white/20 !bg-transparent text-slate-200 hover:!bg-transparent" onClick={() => runCode('')} disabled={!!busy}>重新生成</Button>
          </span></div>}
        {ready && !busy && !error && step === 0 && <Button className="mt-4 bg-gradient-to-r from-amber-400 to-fuchsia-500 font-semibold text-black hover:opacity-90" onClick={() => runCode('')}>开始生成</Button>}
      </div>
    </Shell>
  );

  const testing = p.stage === 'testing';
  const working = busy === 'clarify' || busy === 'design' || (busy === 'code' && testing);

  // 页面2/3/6/7：左侧文字区 + 右侧设计图 / 应用
  return (
    <Shell p={p} actions={testing ? (
      <>
        <span className="text-xs text-slate-400">{dirty ? '有未保存的修改' : `已保存 · v${p.code_version}`}</span>
        <Button size="sm" variant="outline" className="!bg-transparent border-white/20 text-slate-200 hover:!bg-transparent" onClick={save} disabled={!!busy}><Save className="mr-1 h-4 w-4" />保存</Button>
        <Button size="sm" className="bg-gradient-to-r from-amber-400 to-fuchsia-500 font-semibold text-black hover:opacity-90" onClick={publish} disabled={!!busy}><Rocket className="mr-1 h-4 w-4" />发布</Button>
      </>
    ) : p.design && !working && !questions.length ? (
      <Button size="sm" className="bg-gradient-to-r from-amber-400 to-fuchsia-500 font-semibold text-black hover:opacity-90" onClick={startCode} disabled={!!busy}><Code2 className="mr-1 h-4 w-4" />生成代码</Button>
    ) : null}>
      <div className="flex h-[calc(100vh-57px)]">
        <aside className="flex w-[360px] shrink-0 flex-col border-r border-white/10 bg-[#05060f]/70 backdrop-blur-md">
          <div className="flex-1 space-y-3 overflow-y-auto p-4">
            {p.messages.map((m, i) => (
              <div key={i} className={`whitespace-pre-wrap rounded-lg px-3 py-2 text-sm ${m.role === 'user' ? 'ml-6 bg-gradient-to-r from-amber-500/25 to-fuchsia-500/25' : 'mr-6 bg-white/5 text-slate-300'}`}>{m.content}</div>
            ))}
            {questions.length > 0 && (
              <div className="space-y-3 rounded-lg border border-amber-300/40 bg-amber-400/10 p-3">
                <div className="text-sm font-medium">生成设计图前，我需要确认几个问题：</div>
                {questions.map((q, i) => (
                  <div key={i}>
                    <div className="mb-1 text-sm">{i + 1}. {q.question}</div>
                    <div className="flex flex-wrap gap-1.5">
                      {q.options.map((o) => <button key={o} onClick={() => setAnswers({ ...answers, [i]: o })} className={`rounded border px-2 py-0.5 text-xs ${answers[i] === o ? 'border-amber-300 bg-amber-400 text-black' : 'border-white/20 text-slate-300'}`}>{o}</button>)}
                    </div>
                    <input value={q.options.includes(answers[i]) ? '' : answers[i] || ''} onChange={(e) => setAnswers({ ...answers, [i]: e.target.value })} placeholder="或自行输入…" className="mt-1.5 w-full rounded border border-white/10 bg-transparent px-2 py-1 text-xs outline-none" />
                  </div>
                ))}
                <Button size="sm" className="w-full bg-gradient-to-r from-amber-400 to-fuchsia-500 font-semibold text-black hover:opacity-90" onClick={submitAnswers}>提交回答，开始生成</Button>
              </div>
            )}
            {working && <div className="flex items-center gap-2 text-sm text-indigo-300"><Loader2 className="h-4 w-4 animate-spin" />{busy === 'clarify' ? '正在理解需求…' : busy === 'design' ? '正在生成设计图…' : '正在修改代码…'}</div>}
            {error && !working && <div className="rounded bg-red-500/10 p-2 text-sm text-red-300">{error}
              <button className="ml-2 underline" onClick={() => (testing ? undefined : runClarify(pending))}>{testing ? '' : '重试'}</button></div>}
          </div>
          <div className="border-t border-white/10 p-3">
            <Textarea value={input} onChange={(e) => setInput(e.target.value)} rows={3} disabled={working || questions.length > 0}
              placeholder={testing ? '描述要修改的功能，AI 会修改代码…' : '描述你想修改设计图的地方…'}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (testing) sendCodeEdit(); else sendDesignEdit(); } }}
              className="resize-none border-white/10 bg-white/5 text-slate-100" />
            <Button size="sm" className="mt-2 w-full bg-gradient-to-r from-amber-400 to-fuchsia-500 font-semibold text-black hover:opacity-90" disabled={working || !input.trim() || questions.length > 0} onClick={testing ? sendCodeEdit : sendDesignEdit}><Send className="mr-1 h-4 w-4" />发送</Button>
          </div>
        </aside>
        <main className="relative flex-1 overflow-hidden">
          {testing ? (
            <div className="flex h-full flex-col">
              <div className="flex items-center gap-2 border-b border-white/10 bg-[#05060f]/70 px-4 py-2 text-sm backdrop-blur-md">
                {(['app', 'code'] as const).map((v) => <button key={v} onClick={() => setView(v)} className={`rounded px-3 py-1 ${view === v ? 'bg-white/10 text-white' : 'text-slate-400'}`}>{v === 'app' ? '应用测试' : '源码'}</button>)}
                <span className="rounded bg-emerald-500/20 px-2 py-0.5 text-xs text-emerald-300">测试中</span>
                <div className="ml-auto flex gap-2">
                  <Button size="sm" variant="ghost" className="text-slate-300" onClick={() => setFrameKey((k) => k + 1)}><RefreshCw className="h-4 w-4" /></Button>
                  <Button size="sm" variant="ghost" className="text-slate-300" onClick={download}><Download className="mr-1 h-4 w-4" />下载代码</Button>
                </div>
              </div>
              {view === 'app' ? (
                <iframe key={frameKey} title="测试应用" srcDoc={p.demo_html} className="flex-1 bg-white" sandbox="allow-scripts allow-forms allow-modals allow-same-origin" />
              ) : (
                <div className="flex min-h-0 flex-1">
                  <ul className="w-60 overflow-y-auto border-r border-white/10 py-2 text-xs">
                    {p.code_files.map((f, i) => <li key={f.path}><button onClick={() => setFile(i)} className={`w-full truncate px-3 py-1 text-left ${i === file ? 'bg-amber-400/15 text-white' : 'text-slate-400'}`}>{f.path}</button></li>)}
                  </ul>
                  <pre className="flex-1 overflow-auto bg-[#080a12] p-4 text-xs leading-relaxed text-slate-200">{p.code_files[file]?.content}</pre>
                </div>
              )}
              {busy === 'code' && <Overlay text="正在根据你的描述修改代码…" />}
            </div>
          ) : p.design ? (
            <div className="h-full overflow-auto bg-[#05060f]/40 bg-[radial-gradient(#ffffff14_1px,transparent_1px)] [background-size:20px_20px]">
              <div className="sticky left-0 top-0 z-10 flex items-center gap-2 border-b border-white/10 bg-[#05060f]/70 px-4 py-2 text-xs text-slate-300 backdrop-blur-md">
                <div className="flex overflow-hidden rounded-md border border-white/15">
                  {([['desktop', <Monitor key="d" className="h-3.5 w-3.5" />, '电脑'], ['mobile', <Smartphone key="m" className="h-3.5 w-3.5" />, '手机']] as const).map(([d, icon, label]) => (
                    <button key={d} onClick={() => { setDevice(d); setCustomOpen(false); }} aria-pressed={device === d} className={`flex items-center gap-1 px-2.5 py-1 ${device === d ? 'bg-amber-400 font-medium text-black' : 'text-slate-300 hover:bg-white/10'}`}>{icon}{label}</button>
                  ))}
                </div>
                <select aria-label="尺寸" value={customOpen || presetKey < 0 ? 'custom' : String(presetKey)}
                  onChange={(e) => { if (e.target.value === 'custom') setCustomOpen(true); else { setCustomOpen(false); const x = SIZE_PRESETS[device][Number(e.target.value)]; setVp(x.w, x.h); } }}
                  className="rounded-md border border-white/15 bg-[#0b0d1a] px-2 py-1 text-slate-200 outline-none focus:border-amber-300">
                  {SIZE_PRESETS[device].map((x, i) => <option key={x.label} value={i}>{x.label}</option>)}
                  <option value="custom">自定义尺寸…</option>
                </select>
                {(customOpen || presetKey < 0) && (
                  <span className="flex items-center gap-1">
                    <input type="number" aria-label="宽度" min={SIZE_LIMITS[device][0]} max={SIZE_LIMITS[device][1]} defaultValue={vp.w} key={`w-${device}-${vp.w}`}
                      onBlur={(e) => setVp(Number(e.target.value), vp.h)} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                      className="w-16 rounded-md border border-white/15 bg-[#0b0d1a] px-1.5 py-1 text-slate-100 outline-none focus:border-amber-300" />
                    ×
                    <input type="number" aria-label="高度" defaultValue={vp.h} key={`h-${device}-${vp.h}`}
                      onBlur={(e) => setVp(vp.w, Number(e.target.value))} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
                      className="w-16 rounded-md border border-white/15 bg-[#0b0d1a] px-1.5 py-1 text-slate-100 outline-none focus:border-amber-300" />
                    <span className="text-slate-500">px（宽 {SIZE_LIMITS[device][0]}~{SIZE_LIMITS[device][1]}）</span>
                  </span>
                )}
                <span className="rounded bg-white/10 px-2 py-0.5">版本 v{p.design_version}</span>左侧为页面线框图，右侧为操作说明；实线为前进流转，虚线为返回/异常流转
              </div>
              <FlowDiagram design={p.design} device={device} viewport={vp} />
              {working && <Overlay text={busy === 'clarify' ? '正在分析修改要求…' : '正在更新设计图…'} />}
            </div>
          ) : (
            <div className="flex h-full items-center justify-center p-6">
              <div className="w-full max-w-lg rounded-2xl border border-white/15 bg-[#0b0d1a]/80 p-8 text-center shadow-[0_0_80px_-20px_rgba(251,146,60,0.45)] backdrop-blur-md">
                <div className="mb-5 flex justify-center"><UltimateLogo size="sm" /></div>
                <h2 className="text-xl font-semibold text-white">{questions.length ? '需要你确认几个问题' : busy === 'design' ? '正在生成设计图' : busy === 'clarify' ? '正在理解你的需求' : '准备生成设计图'}</h2>
                <p className="mx-auto mt-2 line-clamp-3 max-w-md text-sm text-slate-300">{p.requirement}</p>
                <ol className="mx-auto mt-6 max-w-xs space-y-3 text-left text-sm">
                  {[
                    { label: '提交需求', state: 'done' },
                    { label: questions.length ? '等待你回答问题' : '理解与澄清需求', state: questions.length || busy === 'clarify' ? 'active' : 'done' },
                    { label: '生成带状态流转的设计图', state: busy === 'design' ? 'active' : 'todo' },
                  ].map((st) => (
                    <li key={st.label} className="flex items-center gap-3">
                      {st.state === 'done' ? <Check className="h-4 w-4 text-emerald-400" /> : st.state === 'active' ? <Loader2 className="h-4 w-4 animate-spin text-amber-300" /> : <span className="h-4 w-4 rounded-full border border-white/25" />}
                      <span className={st.state === 'todo' ? 'text-slate-500' : 'text-slate-100'}>{st.label}</span>
                    </li>
                  ))}
                </ol>
                <p className="mt-6 text-xs text-slate-400">{questions.length ? '请在左侧回答问题，提交后开始生成设计图' : '通常需要 30 秒 ~ 1 分钟，可以离开页面，稍后在“我的项目”中继续'}</p>
              </div>
            </div>
          )}
        </main>
      </div>
      <Dialog open={pubOpen} onOpenChange={setPubOpen}>
        <DialogContent className="border-white/10 bg-[#12152a] text-slate-100">
          <DialogHeader><DialogTitle className="flex items-center gap-2"><Check className="h-5 w-5 text-emerald-400" />发布成功</DialogTitle></DialogHeader>
          <p className="text-sm text-slate-400">应用已上线，任何人都可以通过下面的地址访问，并已展示在首页推荐案例中。</p>
          <div className="flex gap-2">
            <input readOnly value={pubUrl} className="flex-1 rounded border border-white/10 bg-white/5 px-3 py-2 text-sm" />
            <Button size="sm" variant="outline" className="!bg-transparent border-white/20 text-slate-200 hover:!bg-transparent" onClick={() => { navigator.clipboard.writeText(pubUrl); toast.success('已复制链接'); }}><Copy className="h-4 w-4" /></Button>
            <Button size="sm" className="bg-gradient-to-r from-amber-400 to-fuchsia-500 font-semibold text-black hover:opacity-90" onClick={() => window.open(pubUrl, '_blank')}><ExternalLink className="h-4 w-4" /></Button>
          </div>
        </DialogContent>
      </Dialog>
    </Shell>
  );
}

function Shell({ p, actions, children }: { p: Project; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="relative isolate min-h-screen bg-[#03040b] text-slate-100">
      <CosmosBackground />
      <header className="flex h-[57px] items-center gap-3 border-b border-white/10 bg-[#05060f]/60 px-4 backdrop-blur-md">
        <Link to="/" aria-label="返回首页"><UltimateLogo size="sm" /></Link>
        <span className="text-slate-600">/</span><span className="truncate text-sm text-slate-300">{p.title}</span>
        <div className="ml-auto flex items-center gap-2">{actions}</div>
      </header>
      {children}
    </div>
  );
}

const Center = ({ children }: { children: React.ReactNode }) => <div className="flex h-full min-h-[60vh] items-center justify-center text-slate-400">{children}</div>;
const Overlay = ({ text }: { text: string }) => (
  <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#05060f]/70 backdrop-blur-sm">
    <div className="flex items-center gap-2 rounded-lg bg-white/10 px-4 py-3 text-sm"><Loader2 className="h-4 w-4 animate-spin" />{text}</div>
  </div>
);
