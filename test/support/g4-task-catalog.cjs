'use strict';
const common=['time','recurrence','timezone'];
const rows=[
 ['check_job_application_emails','cloud_read',[],25,'last_day'],
 ['check_gmail_metadata','cloud_read',['filter'],25,'last_day'],
 ['india_daily_news','cloud_read',[],6,'today_in'],
 ['public_topic_news','cloud_read',['topic'],6,'today_utc'],
 ['review_reminder','device',['reminder_text'],null,null],
 ['review_handoff','device',['device_draft'],null,null],
];
const catalog=()=>({ok:true,catalog:{version:1,capabilities:rows.map(([id,scopeKind,extra,maxRecords,period])=>({id,scopeKind,requiredFields:[...common,...extra],permission:scopeKind==='device'?'manual_review':'read_only',limits:{maxRecords,period},availability:'advisory'})),recurrence:['daily','weekdays','weekly','once'],clock:'12_or_24h',timezone:'iana',dst:{fold:'earlier',gap:'forward'}}});
module.exports={catalog};
