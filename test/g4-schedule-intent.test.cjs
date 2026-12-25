'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {classifyScheduleIntent,scheduleIntent,scheduleText}=require('../flow-schedule-intent');
test('all explicitly selected, ambiguous or unsupported schedule requests cannot fall through to ordinary chat',()=>{
 for(const p of [
  'Every day at 10 PM check my job application emails and give me a summary',
  'Check my job application emails every day at 10 PM',
  'Check my job application emails at 10 PM every day',
  'Every day check my job application emails at 10 PM',
  '10 PM check my job application emails every day',
  '10 PM every day check my job application emails',
  'Please check my Gmail every day at 10 PM, do not send or change mail',
  'Can you check my Gmail every day at 10 PM?',
  'Remind me not to oversleep tomorrow at 8 AM',
  'Every hour send an email',
  'Run my script every day at 10 PM',
  'Schedule a daily check of stocks and buy them','I want you to schedule a reminder','Check Gmail at 10 PM','Every other day check my email at 10 PM',
  '/task',
 ]) assert.notEqual(classifyScheduleIntent(p).kind,'not_schedule',p);
 assert.deepEqual(classifyScheduleIntent('Remind me at 10 PM to rest'),{kind:'needs_clarification',reason:'missing_recurrence'});
 assert.deepEqual(classifyScheduleIntent('Every day check my job application emails'),{kind:'needs_clarification',reason:'missing_time'});
 assert.deepEqual(classifyScheduleIntent('Every day at 10 check my emails'),{kind:'needs_clarification',reason:'ambiguous_clock'});
});
test('whole-negation, quoted examples, explanation and ordinary present-day questions are not selected',()=>{
 for(const p of [
  'Never check my email every day','Every day at 10 PM, do not check my email',
  'Please do not schedule a daily report at 10 PM',
  '"Every day at 10 PM check Gmail"','Explain how to check email every day at 10 PM',
  'How do I schedule a reminder every day at 10 PM?',
  'Write a schedule for a daily workout','Create a report showing every week of the year','Every day I exercise at 8 AM','Check my emails received at 10 PM','Create a report showing timestamps at 10 AM',
  "Summarize today's news",'Check my emails today','I check email every day at 10 PM',
 ])assert.deepEqual(classifyScheduleIntent(p),{kind:'not_schedule'},p);
 assert.notEqual(classifyScheduleIntent('/task Never check my email every day').kind,'not_schedule');
 assert.equal(scheduleIntent('Check my emails today'),false);
});
test('selected instructions retain mixed write or restriction text for authoritative parsing, never strip scope',()=>{
 for(const p of [
  '/task Every day at 10 PM check Gmail, then send an email',
  'Every day at 10 PM check Gmail, do not send or modify emails',
  'Every day at 10 PM remind me not to send the report',
 ]){assert.notEqual(classifyScheduleIntent(p).kind,'not_schedule');assert.match(scheduleText(p),/send/);}
});

test('selected literal scope remains byte-exact and first-person scheduling directive stays selected',()=>{
 const q='Check Gmail subject "each day" every day at 20:00';
 assert.equal(scheduleText(q),q);
 assert.equal(scheduleText('/task '+q+'.'),q+'.');
 assert.notEqual(classifyScheduleIntent('I want to schedule a task to check Gmail daily at 20:00').kind,'not_schedule');
});
