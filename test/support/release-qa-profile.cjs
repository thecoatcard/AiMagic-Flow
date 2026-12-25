'use strict';
// Fixture-only module, excluded with test/**. No environment/caller pin or
// ordinary application startup path is supported. No native host registration.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const descriptor=Object.freeze({appId:'com.aimagicflow.qa.local',product:'flow',name:'AiMagic Flow QA Fixture',installIdentity:'qa-install-fixture',profileNamespace:'AiMagicFlow-QA-Fixture',endpoint:'http://127.0.0.1:43117',channel:'qa-local',environment:'fixture-local'});
function prepareFixture(app){if(app.isPackaged||app.isReady())throw Error('Only before-ready unpackaged fixture');const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'flow-release-qa-'));const profile=path.join(root,descriptor.profileNamespace);fs.mkdirSync(profile);app.setName(descriptor.name);app.setPath('userData',profile);app.setAppUserModelId(descriptor.appId);return Object.freeze({descriptor,root,profile});}
module.exports={prepareFixture,descriptor};
