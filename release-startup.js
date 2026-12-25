'use strict';
// No independently verified production release trust is configured. Local
// unpackaged fixture use remains available; package labels/self-issued build
// metadata cannot authorize the real installed profile.
function allowInstalledStartup(app){return app.isPackaged===false;}
module.exports={allowInstalledStartup};
