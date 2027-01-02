// scripts/lib/cc-stamp.mjs — a time in a prompt or a handoff is stamped, never typed
// (cc-551): what `pnpm cc:prompt --stamp` puts in, and where. Pure: no file, no clock.
// Whoever writes one puts TOKEN where the time goes; cc:prompt <n> gives a problem while
// one is left, and the runner starts no prompt that has a problem.

export const TOKEN = "{{now}}";

/** What is left out is blanked, so every other character stays where it was. */
const blank = (s) => s.replace(/[^\n]/g, " ");
/** A code span: a run of backticks up to the next run of the same length. */
const SPAN = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g;
/** A line that ends the paragraph before it, so no code span reaches over it: blank, a heading, a list item, a table row. */
const NEW_BLOCK = /^\s*(?:$|#{1,6}\s|[-*+]\s|\d+[.)]\s|\|)/;
const FENCE = /^\s*(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+)?(`{3,}|~{3,})(.*)$/;

/** The text with its fenced code blocks and its code spans blanked. An open fence runs to the end, as it does in Markdown. */
function withoutCode(text) {
  const out = [];
  let block = "";
  let fence = null;
  const flush = () => {
    out.push(block.replace(SPAN, blank));
    block = "";
  };
  for (const line of text.split(/(?<=\n)/)) {
    const [, run, rest] = FENCE.exec(line.replace(/\r?\n$/, "")) ?? [];
    if (fence) {
      if (run?.[0] === fence[0] && run.length >= fence.length && !rest.trim()) fence = null;
      out.push(blank(line));
    } else if (run && !(run[0] === "`" && rest.includes("`"))) {
      flush();
      fence = run;
      out.push(blank(line));
    } else {
      if (NEW_BLOCK.test(line)) flush();
      block += line;
    }
  }
  flush();
  return out.join("");
}

/** Where each TOKEN stands that is no code: one in backticks or in a code block is text about the token. */
function places(text) {
  if (!text.includes(TOKEN)) return []; // the runner asks this of every prompt, every minute
  const prose = withoutCode(text);
  const at = [];
  for (let i = prose.indexOf(TOKEN); i !== -1; i = prose.indexOf(TOKEN, i + TOKEN.length)) at.push(i);
  return at;
}

export const holdsToken = (text) => places(text).length > 0;

/** `text` with `now` for each TOKEN that is no code: { text, count }. */
export function stampText(text, now) {
  const at = places(text);
  let out = "";
  let from = 0;
  for (const i of at) {
    out += text.slice(from, i) + now;
    from = i + TOKEN.length;
  }
  return { text: out + text.slice(from), count: at.length };
}

/**
 * An instant as a header writes it: `Sat 01-02 13:05 PST (21:05Z)`, and with UTC's day
 * where that is another one: `Fri 01-01 17:37 PST (01:37Z 01-02)`. The machine's zone,
 * unless one is given.
 */
export function stampOf(ms, timeZone) {
  const read = (zone) => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone, weekday: "short", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short",
    }).formatToParts(ms);
    const p = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
    return { weekday: p.weekday, day: `${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, zone: p.timeZoneName };
  };
  const here = read(timeZone);
  const utc = read("UTC");
  return `${here.weekday} ${here.day} ${here.time} ${here.zone} (${utc.time}Z${utc.day === here.day ? "" : ` ${utc.day}`})`;
}
