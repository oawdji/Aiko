import 'dotenv/config';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { healthRoute } from './api/health';
import { bootstrapRoute } from './bootstrap/route';
import { conversationsRoute } from './conversations/route';
import { chatRoute } from './chat/route';
import { settingsRoute } from './settings/route';
import { memoriesRoute } from './memories/route';
import { stateTimelineRoute } from './state-timeline/route';
import { dataControlRoute } from './data-control/route';
import { personaRoute } from './persona/route';
import { proactiveRoute } from './proactive/route';
import { pluginsRoute } from './plugins/route';
import { summariesRoute } from './summaries/route';
import { promptSnapshotsRoute } from './prompt-snapshots/route';
import { diaryRoute } from './diary/route';
import { dreamRoute } from './dream/route';
import { relationshipRoute } from './relationship/route';
import { emotionInternalRoute } from './emotion/internal-route';
import { loadExternalPlugins } from './plugins/loader';
import { devMockChatRoute } from './api/dev-mock-chat';
import { loadServerConfig } from './config/server';
import { loadDbConfig } from './config/db';
import { loadLlmConfig } from './config/llm';
import { getDb } from './db';
import { runMigrations } from './db/migrate';
import { ensureMemorySearchIndex } from './memories/search-index';
import { seedDefaultData } from './db/seed';
import { assertPersonaCoreIntact } from './persona/repository';
import { DEFAULT_AGENT_ID } from '@aiko/shared';

const app = new Hono();

app.use(
  '/api/*',
  cors({
    origin: ['http://127.0.0.1:5173', 'http://localhost:5173'],
  }),
);

app.route('/api', healthRoute);
app.route('/api', bootstrapRoute);
app.route('/api', conversationsRoute);
app.route('/api', chatRoute);
app.route('/api', settingsRoute);
app.route('/api', memoriesRoute);
app.route('/api', stateTimelineRoute);
app.route('/api', dataControlRoute);
app.route('/api', personaRoute);
app.route('/api', proactiveRoute);
app.route('/api', pluginsRoute);
app.route('/api', summariesRoute);
app.route('/api', promptSnapshotsRoute);
app.route('/api', diaryRoute);
app.route('/api', dreamRoute);
app.route('/api', relationshipRoute);
// 内部路由：插件进程内调用同一实现，不经 /api 对外面文档化
app.route('/internal', emotionInternalRoute);
// mock 端点仅限开发环境，不随生产构建暴露
if (process.env.NODE_ENV !== 'production') {
  app.route('/api', devMockChatRoute);
}

try {
  const llm = loadLlmConfig();
  console.log(`LLM ready: ${llm.baseUrl} / ${llm.model}`);
} catch (error) {
  console.warn(`[warn] ${error instanceof Error ? error.message : String(error)}`);
}

const config = loadServerConfig();

const dbConfig = loadDbConfig();
const db = getDb();
runMigrations(db, dbConfig.migrationsFolder);
ensureMemorySearchIndex(db);
seedDefaultData(db, new Date().toISOString());
try {
  const loaded = await loadExternalPlugins(undefined, app);
  if (loaded.length > 0) {
    console.log(`Plugins loaded: ${loaded.map((p) => p.manifest.id).join(', ')}`);
  }
} catch (error) {
  console.warn(`[warn] plugin loading failed: ${error instanceof Error ? error.message : String(error)}`);
}
assertPersonaCoreIntact(db, DEFAULT_AGENT_ID);
console.log(`Database ready (migrations + seed applied, persona core verified): ${db.databasePath}`);

serve(
  { fetch: app.fetch, hostname: '127.0.0.1', port: config.port },
  (info) => {
    console.log(`Aiko server listening on http://127.0.0.1:${info.port}`);
  },
);