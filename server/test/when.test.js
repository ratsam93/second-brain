// The time in "remind me ...", in English, Hindi and Hinglish.
import assert from "node:assert/strict";
import { test } from "node:test";
import { instant, next, onlyTime, reminder, sayRepeat, sayTime } from "../src/when.js";
import { local } from "../src/message.js";

const INDIA = "Asia/Kolkata", NOW = Date.parse("2026-12-24T10:00:00+05:30"); // a Thursday
const at = (ms, zone = INDIA) => ms && local(new Date(ms).toISOString(), zone);
const read = (words, now = NOW, zone = INDIA) => { const r = reminder(words, now, zone); return r && [r.text, at(r.at, zone)]; };

test("the time and what is left without it", () => {
  const cases = {
    "remind me to call Raj on Friday at 5": ["call Raj", "2026-12-25 17:00"],
    "Remind me tomorrow at 9am to pay the bill.": ["pay the bill", "2026-12-25 09:00"],
    "can you please remind me to call Raj tomorrow?": ["call Raj", "2026-12-25 09:00"],
    "set a reminder for 6:30 pm to take medicine": ["take medicine", "2026-12-24 18:30"],
    "Tomorrow at 5 remind me to call Raj": ["call Raj", "2026-12-25 17:00"],
    "call Raj tomorrow at 5, remind me": ["call Raj", "2026-12-25 17:00"],
    "Remind me to pay rent on 5 January at 10": ["pay rent", "2027-01-05 10:00"],
    "remind me on 24 Dec 2027 to renew it": ["renew it", "2027-12-24 09:00"],
    "Reminder: dentist on Monday at 11:30": ["dentist", "2026-12-28 11:30"],
    "remind me in 20 minutes": ["", "2026-12-24 10:20"],
    "remind me in 1 hour 30 minutes to leave": ["leave", "2026-12-24 11:30"],
    "remind me in half an hour to check the oven": ["check the oven", "2026-12-24 10:30"],
    "remind me the day after tomorrow at quarter to 8 to leave": ["leave", "2026-12-26 07:45"],
    "remind me at 8 in the evening to call": ["call", "2026-12-24 20:00"],
    "remind me tonight at 9 to lock the door": ["lock the door", "2026-12-24 21:00"],
    "remind me at five thirty pm to leave": ["leave", "2026-12-24 17:30"],
    "remind me to pay in 3 days": ["pay", "2026-12-27 09:00"],
    "remind me on the 5th of next month to pay": ["pay", "2027-01-05 09:00"],
    "remind me on 2026-12-31 at 23:45": ["", "2026-12-31 23:45"],
    "remember to buy milk tomorrow": ["buy milk", "2026-12-25 09:00"],
    "mujhe kal 5 baje Raj ko call karna yaad dilana": ["Raj ko call karna", "2026-12-25 17:00"],
    "kal subah yaad dila dena ki doodh lana hai": ["doodh lana hai", "2026-12-25 09:00"],
    "sade 5 baje chai yaad dilana": ["chai", "2026-12-24 17:30"],
    "parso shaam 7 baje reminder laga do dentist ka": ["dentist", "2026-12-26 19:00"],
    "मुझे कल शाम 6 बजे दवा लेना याद दिलाना": ["दवा लेना", "2026-12-25 18:00"],
    "मुझे कल सुबह ८ बजे दवा लेना याद दिला देना": ["दवा लेना", "2026-12-25 08:00"],
  };
  for (const [words, wanted] of Object.entries(cases)) assert.deepEqual(read(words), wanted, words);
});

test("times as people say them", () => {
  const cases = {
    "remind me at 5 45 pm to call Raj": ["call Raj", "2026-12-24 17:45"], "remind me at five forty five pm to call": ["call", "2026-12-24 17:45"],
    "remind me tomorrow at 8 30 to leave": ["leave", "2026-12-25 08:30"], "remind me at ten to five to leave": ["leave", "2026-12-24 16:50"],
    "remind me at 20 past 5 to call": ["call", "2026-12-24 17:20"], "remind me at quarter to 8 pm to eat": ["eat", "2026-12-24 19:45"],
    "remind me 2 hours 30 minutes later to call": ["call", "2026-12-24 12:30"], "remind me forty five minutes later to call": ["call", "2026-12-24 10:45"],
    "remind me two and a half hours from now to call": ["call", "2026-12-24 12:30"], "remind me in 1.5 hours to call": ["call", "2026-12-24 11:30"],
    "remind me in one hour twenty five minutes to call": ["call", "2026-12-24 11:25"], "1 ghante 30 minute baad yaad dilana": ["", "2026-12-24 11:30"],
    "saadhe teen ghante baad yaad dilana": ["", "2026-12-24 13:30"], "paune do ghante baad yaad dilana": ["", "2026-12-24 11:45"],
    "remind me one hour before my flight at 9 pm": ["my flight", "2026-12-24 20:00"], "remind me 15 minutes before 6 pm to join": ["join", "2026-12-24 17:45"],
    "remind me 2 days before 5 January at 10 to pay": ["pay", "2027-01-03 10:00"], "kal 5 baje se 10 minute pehle yaad dilana": ["", "2026-12-25 16:50"],
    "remind me a week from Friday at 5 to call mom": ["call mom", "2027-01-01 17:00"], "remind me on 28.12 at 7 pm to call Raj": ["call Raj", "2026-12-28 19:00"],
    "remind me 28th at 5 pm to call": ["call", "2026-12-28 17:00"], "remind me on twenty eighth December at 5 pm to call": ["call", "2026-12-28 17:00"],
    "remind me on New Year's Day at 5 to call": ["call", "2027-01-01 17:00"], "remind me Sat 5pm to call": ["call", "2026-12-26 17:00"],
    "mangal ko 5 baje yaad dilana": ["", "2026-12-29 17:00"], "remind me on Monday 4 January at 3pm to visit": ["visit", "2027-01-04 15:00"],
    "remind me at 5 call Raj": ["call Raj", "2026-12-24 17:00"],
  };
  for (const [words, wanted] of Object.entries(cases)) {
    assert.deepEqual(read(words), wanted, words);
    assert.ok(!reminder(words, NOW, INDIA).unsure, words);
  }
});

test("the time of the event and the time to be reminded", () => {
  const cases = {
    "kal 5 baje flight hai, 3 baje yaad dilana": ["kal 5 baje flight hai", "2026-12-25 15:00"], "kal 10 baje ki flight hai, subah 7 baje yaad dilana": ["kal 10 baje ki flight hai", "2026-12-25 07:00"],
    "5 baje meeting hai, mujhe 4 baje yaad dilana": ["5 baje meeting hai", "2026-12-24 16:00"], "6 baje ki train ka 5 baje yaad dilana": ["6 baje ki train ka", "2026-12-24 17:00"],
    "Friday ko exam hai, Thursday ko yaad dilana": ["Friday ko exam hai", "2026-12-31 09:00"], "flight kal 5 baje hai, 2 ghante pehle yaad dilana": ["flight hai", "2026-12-25 15:00"],
    "mujhe kal subah yaad dilana ki 5 baje doctor ke paas jana hai": ["5 baje doctor ke paas jana hai", "2026-12-25 09:00"],
    "mujhe kal yaad dilana ki 5 baje meeting hai": ["5 baje meeting hai", "2026-12-25 09:00"],
    "I have a flight on Friday at 9 am, remind me on Thursday at 8 pm": ["I have a flight on Friday at 9 am", "2026-12-24 20:00"],
    "Dentist tomorrow at 5. Remind me at 4": ["Dentist tomorrow at 5", "2026-12-25 16:00"],
    "meeting with Raj tomorrow at 4, remind me 15 minutes before": ["meeting with Raj", "2026-12-25 15:45"],
    "remind me at 9 pm about the meeting tomorrow at 5": ["the meeting tomorrow at 5", "2026-12-24 21:00"],
    "Meeting tomorrow at 5, remind me in the morning": ["Meeting tomorrow at 5", "2026-12-25 09:00"], "kal 5 baje flight hai, subah yaad dilana": ["kal 5 baje flight hai", "2026-12-25 09:00"],
    "Movie tomorrow at 9 pm. Remind me at 8": ["Movie tomorrow at 9 pm", "2026-12-25 20:00"], "Bus at 11:30 pm. Remind me at 11": ["Bus at 11:30 pm", "2026-12-24 23:00"],
    "kal shaam ko meeting hai, dopahar 2 baje yaad dilana": ["kal shaam ko meeting hai", "2026-12-25 14:00"], "kal 5 baje flight hai, mujhe 3 baje pack karna yaad dilana": ["kal 5 baje flight hai, pack karna", "2026-12-25 15:00"],
    "kal 5 baje flight hai, 3 baje yaad dilana ki pack karna hai": ["kal 5 baje flight hai, pack karna hai", "2026-12-25 15:00"], "Dentist tomorrow at 5. Remind me at 4 to leave": ["Dentist tomorrow at 5, leave", "2026-12-25 16:00"],
    "Exam on Monday at 9. Remind me the day before to revise": ["Exam, revise", "2026-12-27 09:00"], "Party on Saturday at 8 pm, remind me 30 mins earlier": ["Party", "2026-12-26 19:30"],
    "Class every Monday at 5 pm. Remind me at 4": ["Class every Monday at 5 pm", "2026-12-28 16:00"], "roz subah 7 baje school hai, 6 baje yaad dilana": ["roz subah 7 baje school hai", "2026-12-25 06:00"],
    "remind me in 1:30 hours to leave": ["leave", "2026-12-24 11:30"], "1:30 ghante baad yaad dilana": ["", "2026-12-24 11:30"],
    "remind me two hours after 5 pm to eat": ["eat", "2026-12-24 19:00"],
  };
  for (const [words, wanted] of Object.entries(cases)) assert.deepEqual(read(words), wanted, words);
  assert.deepEqual([read("remind me to call Raj tomorrow at 5 and Neha at 6")[1], reminder("remind me to call Raj tomorrow at 5 and Neha at 6", NOW, INDIA).unsure], ["2026-12-25 18:00", true]);
  assert.equal(reminder("remind me tomorrow to buy milk at 5 and call Raj at 7", NOW, INDIA).unsure, true);
  assert.deepEqual(reminder("Class every Monday at 5 pm. Remind me at 4", NOW, INDIA).repeat, { days: [1], clock: "16:00" });
  for (const words of ["remind me tomorrow morning to call Raj at 5", "Flight on Friday at 9 am, remind me on Thursday at 8", "kal 9 baje meeting hai, 10 baje yaad dilana", "Dentist tomorrow at 5. Remind me to pack"]) {
    assert.equal(reminder(words, NOW, INDIA).unsure, true, words);
  }
  for (const words of ["Raj will remind me at 4", "I told Neha to remind me tomorrow"]) assert.equal(reminder(words, NOW, INDIA), null, words);
});

test("a number before \"every day\" belongs to the task", () => {
  for (const [words, text] of Object.entries({ "remind me to take Dolo 650 every day at 9": "take Dolo 650", "remind me to walk 30 minutes daily at 7 am": "walk 30 minutes",
    "remind me to do yoga for an hour every Sunday at 7": "do yoga for an hour" })) {
    const r = reminder(words, NOW, INDIA);
    assert.deepEqual([r.text, Boolean(r.repeat)], [text, true], words);
  }
});

test("what is left over next to a time makes it unsure", () => {
  for (const words of ["remind me on Diwali at 5 pm to call", "som ko 5 baje gym yaad dilana", "remind me 10 minutes before the meeting", "remind me tomorrow to read John 3:16",
    "remind me to call Raj at 9:30 tomorrow or Friday", "remind me in a few hours to call"]) assert.equal(reminder(words, NOW, INDIA).unsure, true, words);
  for (const words of ["har do ghante mein paani yaad dilana", "remind me every second Friday at 5 to call", "remind me every day at 9, 1 and 6 to take pills",
    "remind me every other day to water"]) assert.equal(reminder(words, NOW, INDIA).cannot, "repeat", words);
});

test("numbers and days that are no time stay in the words", () => {
  const cases = {
    "remind me to buy 2 tickets for Saturday tomorrow": ["buy 2 tickets for Saturday", "2026-12-25 09:00"],
    "remind me tomorrow that the meeting is at 5": ["the meeting is at 5", "2026-12-25 09:00"],
    "remind me to read chapter 5 tonight": ["read chapter 5", "2026-12-24 21:00"],
    "remind me to send the daily report at 5": ["send the daily report", "2026-12-24 17:00"],
    "remind me about the Monday meeting on Sunday evening": ["the Monday meeting", "2026-12-27 18:00"],
    "remind me to look at 10 houses tomorrow": ["look at 10 houses", "2026-12-25 09:00"],
    "remind me to sell the shares at 20 tomorrow": ["sell the shares at 20", "2026-12-25 09:00"],
    "remind me to buy the shirt at 20 euro on Friday": ["buy the shirt at 20 euro", "2026-12-25 09:00"],
    "remind me to meet Raj at 5 Park Street tomorrow": ["meet Raj at 5 Park Street", "2026-12-25 09:00"],
  };
  for (const [words, wanted] of Object.entries(cases)) assert.deepEqual(read(words), wanted, words);
});

test("without am or pm the hour is the one that people mean", () => {
  const on = (time, words) => read(words, Date.parse(`2026-12-24T${time}:00+05:30`))[1];
  assert.equal(on("10:00", "remind me at 9"), "2026-12-24 21:00");
  assert.equal(on("08:00", "remind me at 9"), "2026-12-24 09:00");
  assert.equal(on("18:00", "remind me at 5"), "2026-12-25 17:00", "nobody means five in the morning");
  assert.equal(on("04:30", "remind me at 5"), "2026-12-24 05:00", "but then it is near");
  assert.equal(on("23:30", "remind me at 1"), "2026-12-25 01:00");
  assert.equal(on("16:00", "remind me on Thursday at 5"), "2026-12-24 17:00", "today is a Thursday");
  assert.equal(on("18:00", "remind me on Thursday at 5"), "2026-12-31 17:00");
  assert.equal(on("20:00", "remind me in the morning"), "2026-12-25 09:00");
  assert.equal(on("10:00", "remind me at midnight"), "2026-12-25 00:00");
  assert.equal(on("10:00", "remind me on 29 February"), "2028-02-29 09:00");
});

test("what asks for no reminder", () => {
  for (const words of ["this song reminds me of Goa", "these photos remind me of Goa", "don't remind me", "why remind me tomorrow", "remind me what Raj said",
    "remind me where my passport is", "? remind me at 5", "remember to buy milk", "Remember when we met", "yeh gaana uski yaad dilata hai", "call Raj tomorrow at 5",
    "my reminder app is broken", "Reminder: the wifi password is hunter", "Yeh gaana mujhe bachpan ki yaad dila de",
    "Remember to ask Raj about the 5 pm slot", "I set a reminder for 5 pm", "add reminder emails feature", "I want to make a reminder app", "reminder set kiya tha kal 5 baje",
    "Add reminder feature to the CRM", "Remind me the name of the cafe Raj recommended?", "", "he asked me to remind Raj tomorrow", `remind me ${"x ".repeat(600)}`]) assert.equal(reminder(words, NOW, INDIA), null, words);
});

test("without a time, or with one that cannot be, there is none", () => {
  assert.deepEqual(reminder("remind me to call mom", NOW, INDIA), { text: "call mom", unsure: false });
  assert.equal(reminder("remind me to call the bank before lunch", NOW, INDIA).unsure, true);
  assert.equal(reminder("remind me today at 9 am", NOW, INDIA).passed, true);
  assert.equal(reminder("remind me on 5 March 2020", NOW, INDIA).passed, true);
  assert.equal(reminder("remind me every 2 hours to drink water", NOW, INDIA).cannot, "repeat");
  assert.equal(reminder("remind me in 900 years", NOW, INDIA).cannot, "far");
});

test("again and again", () => {
  const cases = { "remind me every day at 9 to take pills": ["take pills", "every day at 9:00 am", "2026-12-25 09:00"],
    "remind me every Monday and Thursday at 7pm to water the plants": ["water the plants", "every Monday and Thursday at 7:00 pm", "2026-12-24 19:00"],
    "remind me every weekday at 8:15 to leave": ["leave", "every weekday at 8:15 am", "2026-12-25 08:15"],
    "remind me every month on the 31st to pay rent": ["pay rent", "every month on the 31st at 9:00 am", "2026-12-31 09:00"],
    "remind me every year on 3 March that it's Mom's birthday": ["it's Mom's birthday", "every year on 3 March at 9:00 am", "2027-03-03 09:00"],
    "remind me every evening to walk": ["walk", "every day at 6:00 pm", "2026-12-24 18:00"], "har mahine ki 5 tarikh ko 10 baje rent yaad dilana": ["rent", "every month on the 5th at 10:00 am", "2027-01-05 10:00"],
    "remind me on the first of every month at 10 to pay rent": ["pay rent", "every month on the 1st at 10:00 am", "2027-01-01 10:00"],
    "remind me every 5 January at 10 to pay": ["pay", "every year on 5 January at 10:00 am", "2027-01-05 10:00"],
    "remind me from Monday to Friday at 8 am to leave": ["leave", "every weekday at 8:00 am", "2026-12-25 08:00"],
    "remind me every weekend at 10 to clean": ["clean", "every Sunday and Saturday at 10:00 am", "2026-12-26 10:00"], "har somvar ko 9 baje gym yaad dilana": ["gym", "every Monday at 9:00 am", "2026-12-28 09:00"],
    "remind me weekly on Friday at 4 to send the numbers": ["send the numbers", "every Friday at 4:00 pm", "2026-12-25 16:00"] };
  for (const [words, [text, says, first]] of Object.entries(cases)) {
    const r = reminder(words, NOW, INDIA);
    assert.deepEqual([r.text, sayRepeat(r.repeat), at(r.at)], [text, says, first], words);
  }
  const month = { month: 31, clock: "09:00" }, dates = [];
  for (let t = NOW, i = 0; i < 4; i++) dates.push(at(t = next(month, t, INDIA)).slice(5, 10));
  assert.deepEqual(dates, ["12-31", "01-31", "02-28", "03-31"], "a short month has its last day");
  assert.equal(at(next({ year: "2-29", clock: "09:00" }, NOW, INDIA)), "2027-02-28 09:00");
});

test("an answer that is only a time", () => {
  const cases = { "2 hours": "2026-12-24 12:00", "half an hour": "2026-12-24 10:30", "Friday at 6": "2026-12-25 18:00", "make it 6pm": "2026-12-24 18:00", tomorrow: "2026-12-25 09:00", "kal subah": "2026-12-25 09:00", "no, in 2 hours": "2026-12-24 12:00",
    5: "2026-12-24 17:00", "6.30": "2026-12-24 18:30", "at 7 please": "2026-12-24 19:00", evening: "2026-12-24 18:00" };
  for (const [words, wanted] of Object.entries(cases)) assert.equal(at(onlyTime(words, NOW, INDIA)?.at), wanted, words);
  for (const words of ["I like Friday", "hello", "buy milk tomorrow", "5 apples", "", "Friday the thirteenth is a film"]) assert.equal(onlyTime(words, NOW, INDIA), null, words);
});

test("a repeated reminder keeps its hour when the clocks change", () => {
  const berlin = "Europe/Berlin", daily = { days: [0, 1, 2, 3, 4, 5, 6], clock: "09:00" };
  let t = Date.parse("2027-03-26T12:00:00Z");
  for (let i = 0; i < 5; i++) assert.match(at(t = next(daily, t, berlin), berlin), / 09:00$/);
  assert.equal(new Date(instant(2027, 7, 1, 9, 0, berlin)).toISOString(), "2027-07-01T07:00:00.000Z");
  assert.equal(new Date(instant(2027, 1, 1, 9, 0, "America/New_York")).toISOString(), "2027-01-01T14:00:00.000Z");
});

test("how a time is said", () => {
  assert.equal(sayTime(NOW + 3600_000, NOW, INDIA), "today at 11:00 am");
  assert.equal(sayTime(NOW + 24 * 3600_000, NOW, INDIA), "tomorrow, Friday 25 December, at 10:00 am");
  assert.equal(sayTime(NOW + 10 * 24 * 3600_000, NOW, INDIA), "on Sunday 3 January 2027 at 10:00 am");
});

test("long and strange words take no long time", () => {
  const start = performance.now();
  for (const words of [`remind me ${"at ".repeat(300)}`, `remind me ${"every monday and ".repeat(55)}`, `remind me ${"1".repeat(900)}`, `remind me ${" ".repeat(900)}x`, `yaad ${"kal ".repeat(200)}`,
    `${"please ".repeat(130)}remind me`, `remind me to ${"in 5 ".repeat(180)}`, `remind me x${", ".repeat(400)}x`,
    `remind me x${", and".repeat(190)} x`, `remind me to pack${" ------ and".repeat(80)} x`, `remind me ${"5 hours and a half ".repeat(50)}`, `remind me ${"sava ".repeat(190)}`]) reminder(words, NOW, INDIA);
  assert.ok(performance.now() - start < 1500, `${performance.now() - start} ms`);
});
