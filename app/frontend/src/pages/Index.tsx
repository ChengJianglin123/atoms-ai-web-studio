import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, ExternalLink, Loader2, Trash2 } from 'lucide-react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import CosmosBackground from '@/components/CosmosBackground';
import UltimateLogo from '@/components/UltimateLogo';
import { api, errMsg, STAGE_LABEL, type Project, type Showcase } from '@/lib/studio';

export default function Index() {
  const nav = useNavigate();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [cases, setCases] = useState<Showcase[] | null>(null);

  const [mine, setMine] = useState<Project[]>([]);
  const [toDelete, setToDelete] = useState<Project | null>(null);
  const [deleting, setDeleting] = useState(false);

  const confirmDelete = async () => {
    if (!toDelete) return;
    setDeleting(true);
    try {
      await api.remove(toDelete.id);
      setMine((list) => list.filter((x) => x.id !== toDelete.id));
      if (toDelete.published) setCases((list) => list?.filter((x) => x.id !== toDelete.id) ?? list);
      toast.success('项目已删除');
      setToDelete(null);
    } catch (e) { toast.error('删除失败', { description: errMsg(e) }); }
    finally { setDeleting(false); }
  };

  useEffect(() => {
    api.showcase().then(setCases).catch(() => setCases([]));
    api.myProjects().then(setMine).catch(() => setMine([]));
  }, []);

  const start = async () => {
    if (!text.trim()) return toast.error('请先描述页面功能与流程');
    setBusy(true);
    try { nav(`/studio/${await api.create(text.trim())}`); }
    catch (e) { toast.error('创建失败', { description: errMsg(e) }); setBusy(false); }
  };

  return (
    <div className="relative isolate min-h-screen bg-[#03040b] text-slate-100">
      <CosmosBackground />
      <header className="mx-auto flex max-w-6xl items-center gap-2 px-6 py-5 text-lg font-bold">
        <UltimateLogo size="sm" />
      </header>
      <section className="mx-auto max-w-4xl px-6 pb-10 pt-2 text-center">
        <div className="mb-6 flex justify-center"><UltimateLogo /></div>
        <h1 className="text-3xl font-bold leading-[1.2] tracking-tight md:text-5xl">
          <span className="block">请描述您的应用</span>
          <span className="block bg-gradient-to-r from-amber-200 via-orange-300 to-fuchsia-400 bg-clip-text text-transparent">让我为您生成</span>
        </h1>
        <p className="mt-4 text-slate-300">输入需求 → 设计图 → 选择技术栈 → 生成代码 → 测试 → 发布上线</p>
        <div className="mt-6 flex flex-col gap-3 rounded-2xl border border-white/15 bg-[#0b0d1a]/70 p-4 text-left shadow-[0_0_80px_-20px_rgba(251,146,60,0.45)] backdrop-blur-md">
          <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={3}
            placeholder="输入页面功能及页面流程，例如：一个待办清单应用，用户登录后可新增、编辑、完成和删除待办…"
            className="min-h-[96px] resize-none rounded-xl border border-white/10 bg-black/30 text-base text-slate-100 placeholder:text-slate-500 focus-visible:ring-1 focus-visible:ring-amber-300/60 focus-visible:ring-offset-0" />
          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-slate-400">Shift + Enter 换行</span>
            <Button onClick={start} disabled={busy} className="h-11 rounded-xl bg-gradient-to-r from-amber-400 to-fuchsia-500 px-6 font-semibold text-black hover:opacity-90">
              {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ArrowRight className="mr-2 h-4 w-4" />}生成设计图
            </Button>
          </div>
        </div>
      </section>
      {mine.length > 0 && (
        <section className="mx-auto max-w-6xl px-6 pb-12">
          <h2 className="mb-4 flex items-center gap-2 text-xl font-semibold text-white"><span className="h-5 w-1 rounded bg-gradient-to-b from-amber-300 to-fuchsia-500" />我的项目</h2>
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {mine.map((m) => {
              const s = STAGE_LABEL[m.stage] || STAGE_LABEL.clarify;
              return (
                <div key={m.id} role="link" tabIndex={0} onClick={() => nav(`/studio/${m.id}`)}
                  onKeyDown={(e) => { if (e.key === 'Enter') nav(`/studio/${m.id}`); }}
                  className="group relative cursor-pointer flex flex-col rounded-xl border border-white/10 bg-[#0b0d1a]/80 p-4 text-left backdrop-blur transition hover:-translate-y-1 hover:border-amber-300/60">
                  <button type="button" aria-label="删除项目" onClick={(e) => { e.stopPropagation(); setToDelete(m); }}
                    className="absolute bottom-3 right-3 rounded-md p-1.5 text-slate-400 opacity-70 transition hover:bg-red-500/20 hover:text-red-300 group-hover:opacity-100">
                    <Trash2 className="h-4 w-4" />
                  </button>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="line-clamp-1 font-semibold">{m.title || '未命名项目'}</h3>
                    <span className={`shrink-0 rounded px-2 py-0.5 text-xs ${s.done ? 'bg-emerald-500/20 text-emerald-300' : 'bg-amber-500/20 text-amber-300'}`}>{m.published ? '已发布' : s.text}</span>
                  </div>
                  <p className="mt-1 line-clamp-2 flex-1 text-sm text-slate-300">{m.summary || m.requirement}</p>
                  <span className="mt-3 inline-flex items-center gap-1 text-sm text-amber-300">{s.done ? '打开项目' : '继续'} <ArrowRight className="h-3 w-3" /></span>
                </div>
              );
            })}
          </div>
        </section>
      )}
      <section className="mx-auto max-w-6xl px-6 pb-20">
        <h2 className="mb-4 flex items-center gap-2 text-xl font-semibold text-white"><span className="h-5 w-1 rounded bg-gradient-to-b from-amber-300 to-fuchsia-500" />推荐案例</h2>
        {cases === null ? <p className="text-slate-400">加载中…</p> : cases.length === 0 ? (
          <p className="rounded-xl border border-dashed border-white/15 bg-[#0b0d1a]/60 p-10 text-center text-slate-400">还没有发布的案例，发布你的第一个应用吧</p>
        ) : (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {cases.map((c) => (
              <a key={c.id} href={`/p/${c.slug}`} target="_blank" rel="noreferrer"
                className="group overflow-hidden rounded-xl border border-white/10 bg-[#0b0d1a]/80 backdrop-blur transition hover:-translate-y-1 hover:border-amber-300/60">
                <div className="relative aspect-[16/10] overflow-hidden bg-white">
                  <iframe title={c.title} src={`/p/${c.slug}`} loading="lazy" tabIndex={-1} aria-hidden
                    className="pointer-events-none absolute left-0 top-0 h-[400%] w-[400%] origin-top-left scale-[0.25] border-0" />
                </div>
                <div className="p-4">
                  <h3 className="line-clamp-1 font-semibold text-white">{c.title}</h3>
                  <p className="mt-1 line-clamp-2 text-sm text-slate-300">{c.summary}</p>
                  <div className="mt-3 flex flex-wrap gap-1 text-xs">
                    {[c.frontend_stack, c.backend_stack].filter(Boolean).map((s) => <span key={s} className="rounded bg-white/10 px-2 py-0.5 text-slate-200">{s}</span>)}
                  </div>
                  <span className="mt-3 inline-flex items-center gap-1 text-sm text-amber-300">访问 <ExternalLink className="h-3 w-3" /></span>
                </div>
              </a>
            ))}
          </div>
        )}
      </section>
      <AlertDialog open={!!toDelete} onOpenChange={(o) => { if (!o && !deleting) setToDelete(null); }}>
        <AlertDialogContent className="border-white/15 bg-[#0b0d1a] text-slate-100">
          <AlertDialogHeader>
            <AlertDialogTitle>确定删除项目“{toDelete?.title || '未命名项目'}”？</AlertDialogTitle>
            <AlertDialogDescription className="text-slate-400">删除后设计图、代码和对话记录都无法恢复{toDelete?.published ? '，已发布的线上地址也将无法访问，并从推荐案例中移除' : ''}。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting} className="border-white/20 !bg-transparent text-slate-200 hover:!bg-transparent hover:text-white">取消</AlertDialogCancel>
            <AlertDialogAction disabled={deleting} onClick={(e) => { e.preventDefault(); confirmDelete(); }} className="bg-red-600 text-white hover:bg-red-500">
              {deleting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
