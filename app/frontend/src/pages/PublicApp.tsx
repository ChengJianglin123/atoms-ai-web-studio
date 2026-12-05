import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api, errMsg } from '@/lib/studio';

export default function PublicApp() {
  const { slug = '' } = useParams();
  const [html, setHtml] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    api.publicApp(slug).then((r) => { setHtml(r.demo_html); document.title = r.title; }).catch((e) => setError(errMsg(e)));
  }, [slug]);
  if (error) return <div className="flex h-screen items-center justify-center text-slate-500">{error}</div>;
  if (!html) return <div className="flex h-screen items-center justify-center text-slate-500">加载中…</div>;
  return <iframe title="app" srcDoc={html} className="h-screen w-screen border-0" sandbox="allow-scripts allow-forms allow-modals allow-same-origin allow-popups" />;
}
