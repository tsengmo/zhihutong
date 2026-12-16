import { loadProfile} from '../src/config.js';
import { appendGroupMessage, getMessagesByDate, getTodayDateStr, saveDraftReport, exportReportToExcel} from '../src/core/store.js';
import { generateReport} from '../src/core/pipeline.js';
import { DEMO} from './demo-data.js';

const profile = loadProfile();
const dateStr = getTodayDateStr();
for (const line of DEMO[profile.id] || DEMO['longterm-care']) {
appendGroupMessage({ text: line.replace(/^\d{1,2}:\d{2}\s*/, ''), sender: 'Staff_A', source: 'demo'}, profile);
}
const messages = getMessagesByDate(dateStr);
const { report, engine, note} = await generateReport(messages, profile);
const draft = { dateStr, profileId: profile.id, systemName: profile.systemName, reportName: profile.reportName, engine, note: note || null, status: 'AI 草稿（待人工核稿）', disclaimer: profile.disclaimer, report, messages, generatedAt: new Date().toISOString()};
saveDraftReport(dateStr, draft);
console.log(`\n=== ${profile.systemName}｜${profile.reportName}（引擎：${engine}）===`);
if (note) console.log('註：', note);
for (const sec of profile.reportSections) console.log(`\n\n${report[sec.key]}`);
console.log('\n', report.followUps.join('；') || '無');
console.log('\nExcel：', exportReportToExcel(dateStr, draft, profile));
