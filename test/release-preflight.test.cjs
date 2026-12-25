'use strict';
const test=require('node:test'),a=require('node:assert/strict');const {assertCleanBuildIdentity}=require('../scripts/write-build-identity.cjs');
test('release prepack refuses unknown or dirty checkout even when old UI can still display it',()=>{const good={commit:'a'.repeat(40),dirty:false};a.equal(assertCleanBuildIdentity(good),good);for(const value of [{commit:null,dirty:true},{commit:'a'.repeat(40),dirty:true},{commit:'BAD',dirty:false},null])a.throws(()=>assertCleanBuildIdentity(value));});
