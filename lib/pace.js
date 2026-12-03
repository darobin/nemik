
import { join } from 'node:path';
import { readFile, writeFile, appendFile } from 'node:fs/promises';
import chalk from 'chalk';
import canRead from './can-read.js';
import { countWords, isoDate, parseDate, daysBetween, addDays, fmt, signed, BAR_WIDTH, SPARKS } from './nanowrimo.js';

const SPARK_DAYS = 60;
const LINE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2}))\s+(\d+)\s*$/;

// Tracks writing pace against a words-per-day expectation until the document reaches
// a total word count. There is no deadline: the schedule follows from the pace.
//
// State is an append-only log next to nemik.config.js, one `<timestamp> <words>` line
// per reading, merged by git with the union driver (set up in .gitattributes). Two
// machines that both record before syncing just end up with both sets of lines, and
// nothing in the file depends on line order, so there is nothing to conflict on.
export async function pace (data, dir, opts = {}) {
  if (!data.document) throw new Error(`Need to have the HTML conversion to count words.`);
  const now = opts.today ? parseDate(opts.today) : new Date();
  const today = isoDate(now);
  const { start = today, perDay = 1000, goal, file = 'pace.txt', cached = false } = opts;
  if (!Number.isInteger(goal) || goal < 1) throw new Error(`pace needs a goal: the total word count to reach.`);
  const logPath = join(dir, file);
  const words = countWords(data.document);
  const dayIndex = daysBetween(start, today) + 1; // 1-based, day 1 is the start date

  let records = (await canRead(logPath)) ? parseLog(await readFile(logPath, 'utf-8')) : [];
  // A cached document may be older than what is already logged, so it is reported but not recorded.
  const last = records.at(-1);
  if (!cached && (!last || last.words !== words || last.date !== today)) {
    const stamp = opts.today ? `${today}T12:00:00Z` : timestamp(now);
    await ensureUnionMerge(dir, file);
    await appendFile(logPath, `${stamp} ${words}\n`);
    records = parseLog(await readFile(logPath, 'utf-8'));
  }

  const report = render({ records, start, perDay, goal, today, dayIndex, words, baseline: opts.baseline });
  console.log(report);
  return report;
}

function render ({ records, start, perDay, goal, today, dayIndex, words, baseline }) {
  const tag = chalk.bold('Pace      ');
  if (dayIndex < 1) {
    return `${tag} starts ${start} · ${fmt(words)} words · goal ${fmt(goal)} at ${fmt(perDay)}/day`;
  }
  // The goal starts from the last reading before the start date, or failing that the first one after.
  if (baseline == null) {
    const before = records.filter(r => r.date < start).at(-1);
    baseline = (before || records[0])?.words ?? words;
  }
  const written = words - baseline;
  const toWrite = Math.max(0, goal - baseline);
  const scheduledDays = Math.ceil(toWrite / perDay);
  const daily = dailySeries({ records, start, baseline, today });

  if (words >= goal) {
    const hit = records.find(r => r.date >= start && r.words >= goal);
    const took = hit ? daysBetween(start, hit.date) + 1 : dayIndex;
    return [
      `${tag} ${chalk.green(`goal reached`)} · ${fmt(words)} of ${fmt(goal)} words · ${fmt(written)} written in ${plural(took, 'day')} (${plural(scheduledDays, 'day')} at ${fmt(perDay)}/day)`,
      sparkLine(daily, perDay),
    ].join('\n');
  }

  const expected = Math.min(toWrite, perDay * dayIndex);
  const diff = written - expected;
  let status;
  if (diff > 0) status = chalk.green(`${fmt(diff)} ahead`);
  else if (diff < 0) status = chalk.yellow(`${fmt(-diff)} behind`);
  else status = chalk.green('on target');
  const lines = [`${tag} day ${dayIndex} · ${fmt(written)} written · ${status} (target ${fmt(expected)})`];

  // progress towards the total, with a marker at where the pace says we ought to be
  const cell = (n) => Math.max(0, Math.min(BAR_WIDTH, Math.round((n / goal) * BAR_WIDTH)));
  const fill = cell(words);
  const marker = cell(baseline + expected);
  const colour = diff < 0 ? chalk.yellow : chalk.green;
  const cells = [...Array(BAR_WIDTH)].map((_, i) => (i < fill ? colour('▓') : chalk.dim('░')));
  if (marker < BAR_WIDTH) cells[marker] = chalk.bold.white('│');
  lines.push(`${cells.join('')} ${Math.floor((words / goal) * 100)}% · ${fmt(words)} of ${fmt(goal)}`);

  // pace and where it lands
  const info = [];
  const latest = daily.at(-1);
  if (latest) {
    info.push(latest.span === 1
      ? `today ${fmt(signed(latest.words))}`
      : `${fmt(signed(latest.words * latest.span))} since ${latest.from} (${latest.span} days)`);
  }
  const avg = written / dayIndex;
  info.push(`avg ${fmt(avg)}/day`);
  info.push(`${fmt(goal - words)} to go`);
  const scheduled = addDays(start, scheduledDays - 1);
  if (avg > 0) {
    const landing = addDays(today, Math.ceil((goal - words) / avg));
    info.push(landing === scheduled ? `done ${scheduled}` : `done ${landing} at this pace (${scheduled} at ${fmt(perDay)}/day)`);
  }
  else info.push(`done ${scheduled} at ${fmt(perDay)}/day`);
  lines.push(info.join(' · '));
  lines.push(sparkLine(daily, perDay));
  return lines.join('\n');
}

// one spark per day, full height is a day's expectation
function sparkLine (daily, perDay) {
  const shown = daily.slice(-SPARK_DAYS);
  const sparks = shown.map(({ words: w }) => {
    const level = Math.max(0, Math.min(8, Math.round((w / perDay) * 8)));
    if (w >= perDay) return chalk.green(SPARKS[level]);
    if (w <= 0) return chalk.red('▁');
    return chalk.yellow(SPARKS[level]);
  });
  const scope = daily.length > shown.length ? `last ${shown.length} days, ` : '';
  return `${sparks.join('')}  ${chalk.dim(`(${scope}full bar = ${fmt(perDay)} words/day)`)}`;
}

// Words per day from the start to today. A day's count is its last reading. Days
// without a reading share evenly what the next reading adds.
function dailySeries ({ records, start, baseline, today }) {
  const perDate = new Map();
  for (const r of records) if (r.date >= start && r.date <= today) perDate.set(r.date, r.words);
  const series = [];
  let prevDate = addDays(start, -1);
  let prevCount = baseline;
  for (const [date, count] of perDate) {
    const span = daysBetween(prevDate, date);
    for (let i = 0; i < span; i++) series.push({ words: (count - prevCount) / span, span, from: prevDate });
    prevDate = date;
    prevCount = count;
  }
  return series;
}

// Sorted by time. Anything that isn't a reading is skipped, which includes the
// conflict markers git leaves behind if the union merge isn't set up on a machine.
export function parseLog (text) {
  return text.split('\n')
    .map(line => line.match(LINE))
    .filter(Boolean)
    .map(([, stamp, words]) => ({ stamp, time: Date.parse(stamp), date: stamp.slice(0, 10), words: Number(words) }))
    .sort((a, b) => a.time - b.time);
}

// Tell git to keep both sides' lines when the log was appended to on two machines.
async function ensureUnionMerge (dir, file) {
  const path = join(dir, '.gitattributes');
  const rule = `${file} merge=union`;
  const current = (await canRead(path)) ? await readFile(path, 'utf-8') : '';
  if (current.split('\n').some(line => line.trim() === rule)) return;
  await writeFile(path, `${current}${current && !current.endsWith('\n') ? '\n' : ''}${rule}\n`);
}

// local time with its UTC offset: the date part is the writer's day, the whole thing sorts by instant
function timestamp (d) {
  const pad = (n) => String(Math.trunc(Math.abs(n))).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return `${isoDate(d)}T${time}${off < 0 ? '-' : '+'}${pad(off / 60)}:${pad(off % 60)}`;
}
function plural (n, word) {
  return `${fmt(n)} ${word}${n === 1 ? '' : 's'}`;
}
