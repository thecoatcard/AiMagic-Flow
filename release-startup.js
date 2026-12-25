'use strict';
const {loadBuildIdentity}=require('./build-identity');
// Labelled artefacts cannot silently open the real installed profile. A future
// isolated QA installer needs its own approved pinned app/installation/profile.
function allowInstalledStartup(app){if(!app.isPackaged)return true;const build=loadBuildIdentity(app);return !!build&&build.label===null&&build.dirty===false&&typeof build.commit==='string';}
module.exports={allowInstalledStartup};
