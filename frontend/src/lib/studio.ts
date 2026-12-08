import { client } from '@/lib/api';

export type Stage = 'clarify' | 'design' | 'stack' | 'coding' | 'verifying' | 'ci' | 'testing';
export interface ChatMsg { role: 'user' | 'ai'; content: string }
export interface DesignElement { label: string; type: string; action: string; states: string[] }
export interface DesignPage { id: string; name: string; description: string; background?: string; html?: string; page?: string; state?: string; data?: string[]; elements: DesignElement[] }
export interface DesignTheme { background: string; surface: string; primary: string; text: string; header: string }
export interface Transition { from: string; to: string; trigger: string }
export interface Design { title: string; summary: string; theme?: DesignTheme; pages: DesignPage[]; transitions: Transition[] }
export interface CodeFile { path: string; content: string }
export interface Question { question: string; options: string[] }
export type JobKind = 'clarify' | 'design' | 'source' | 'demo' | 'ci' | 'tests';
export interface Job {
  id: number;
  kind: JobKind;
  status: 'queued' | 'running' | 'done' | 'failed';
  error: string;
  args: Record<string, string>;
  result: { questions?: Question[] } | null;
}

export interface Project {
  id: number;
  title: string;
  requirement: string;
  stage: Stage;
  messages: ChatMsg[];
  design: Design | null;
  design_version: number;
  frontend_stack: string;
  backend_stack: string;
  code_files: CodeFile[];
  demo_html: string;
  code_version: number;
  published: boolean;
  slug: string;
  summary: string;
}

export interface Showcase { id: number; title: string; summary: string; slug: string; frontend_stack: string; backend_stack: string }

const parse = <T,>(s: unknown, fb: T): T => {
  if (typeof s !== 'string' || !s) return fb;
  try { return JSON.parse(s) as T; } catch { return fb; }
};

const fromRow = (r: Record<string, unknown>): Project => ({
  id: Number(r.id),
  title: String(r.title ?? ''),
  requirement: String(r.requirement ?? ''),
  stage: (r.stage as Stage) || 'clarify',
  messages: parse<ChatMsg[]>(r.messages, []),
  design: parse<Design | null>(r.design, null),
  design_version: Number(r.design_version ?? 0),
  frontend_stack: String(r.frontend_stack ?? ''),
  backend_stack: String(r.backend_stack ?? ''),
  code_files: parse<CodeFile[]>(r.code_files, []),
  demo_html: String(r.demo_html ?? ''),
  code_version: Number(r.code_version ?? 0),
  published: Boolean(r.published),
  slug: String(r.slug ?? ''),
  summary: String(r.summary ?? ''),
});

const toRow = (p: Partial<Project>) => {
  const d: Record<string, unknown> = { ...p };
  delete d.id;
  if (p.messages) d.messages = JSON.stringify(p.messages);
  if (p.design !== undefined) d.design = p.design ? JSON.stringify(p.design) : '';
  if (p.code_files) d.code_files = JSON.stringify(p.code_files);
  return d;
};

const MY_KEY = 'atoms_my_projects';
const myIds = (): number[] => parse<number[]>(localStorage.getItem(MY_KEY), []);

export const STAGE_LABEL: Record<Stage, { text: string; done: boolean }> = {
  clarify: { text: '需求澄清中', done: false },
  design: { text: '设计图待确认', done: false },
  stack: { text: '待选择技术栈', done: false },
  coding: { text: '代码生成中', done: false },
  verifying: { text: '运行验证中', done: false },
  ci: { text: 'CI 构建测试中', done: false },
  testing: { text: '已生成', done: true },
};

export const errMsg = (e: any) => e?.data?.detail || e?.response?.data?.detail || e?.message || '请求失败';

const invoke = async <T,>(url: string, method: string, data?: unknown): Promise<T> => {
  const res = await client.apiCall.invoke({ url, method, data, options: { timeout: 600_000 } });
  return res.data as T;
};

export const api = {
  async create(requirement: string): Promise<number> {
    const res = await client.entities.projects.create({
      data: toRow({ title: requirement.slice(0, 24), requirement, stage: 'clarify', messages: [{ role: 'user', content: requirement }], design_version: 0, code_version: 0, published: false }),
    });
    const newId = Number(res.data.id);
    localStorage.setItem(MY_KEY, JSON.stringify([newId, ...myIds().filter((x) => x !== newId)]));
    return newId;
  },
  async myProjects(): Promise<Project[]> {
    const res = await client.entities.projects.query({
      query: {}, sort: '-id', limit: 60,
      fields: ['id', 'title', 'requirement', 'stage', 'summary', 'published', 'slug', 'frontend_stack', 'backend_stack'],
    });
    return ((res.data?.items ?? []) as Record<string, unknown>[]).map(fromRow).filter((r) => !!r.id);
  },
  async remove(id: number) { await client.entities.projects.delete({ id: String(id) }); },
  async get(id: number) { return fromRow((await client.entities.projects.get({ id: String(id) })).data); },
  async update(id: number, p: Partial<Project>) { await client.entities.projects.update({ id: String(id), data: toRow(p) }); },
  createJob: (project_id: number, kind: JobKind, args: Record<string, string> = {}) => invoke<Job>('/api/v1/studio/jobs', 'POST', { project_id, kind, args }),
  getJob: (jobId: number) => invoke<Job>(`/api/v1/studio/jobs/${jobId}`, 'GET'),
  latestJob: (projectId: number) => invoke<Job | null>(`/api/v1/studio/projects/${projectId}/latest_job`, 'GET'),
  verify: (id: number, r: { ok: boolean; error: string; visible?: number; controls?: number; changed?: boolean }) => invoke<{ stage: Stage; ok: boolean; error: string }>(`/api/v1/studio/projects/${id}/verify`, 'POST', { visible: 0, controls: 0, changed: false, ...r }),
  publish: (id: number) => invoke<Showcase>('/api/v1/studio/publish', 'POST', { id }),
  showcase: () => invoke<Showcase[]>('/api/v1/studio/showcase', 'GET'),
  publicApp: (slug: string) => invoke<Showcase & { demo_html: string }>(`/api/v1/studio/public/${slug}`, 'GET'),
};

export const FRONTENDS = [
  { id: 'React + TypeScript', desc: '组件化，生态最丰富' },
  { id: 'Vue 3', desc: '上手快，模板语法直观' },
  { id: '原生 HTML/CSS/JS', desc: '零依赖，轻量部署' },
];
export const BACKENDS = [
  { id: 'Python FastAPI', desc: '高性能异步，自动生成文档' },
  { id: 'Node.js Express', desc: '与前端同语言，轻量灵活' },
  { id: 'Java Spring Boot', desc: '企业级，稳定成熟' },
  { id: 'Go Gin', desc: '高并发，部署简单' },
];
