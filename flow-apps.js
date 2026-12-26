'use strict';

// Connected apps (Composio) for Flow. Pure logic: the caller injects the HTTP function and the disable store.
// The Composio key stays on the server. Nothing here runs in the renderer.

const FEATURED = ['gmail', 'googlecalendar', 'googledrive', 'slack', 'github', 'notion'];
const SUPPORTED_CONNECT_TOOLKITS = Object.freeze(['gmail', 'github', 'notion', 'googlesheets', 'googledrive', 'googlecalendar']);
const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const {createFlowAppConnectAttempts,safeConnectUrl}=require('./flow-app-connect-attempt');

const DEFAULT_UNSUPPORTED_REASONS = Object.freeze({
  readOnlyConnect: 'New read-only OAuth connections require the server project-verifier capability to be configured and enabled.',
  reconnect: 'Reconnecting an existing app is not enabled on this build yet. Verify or keep the existing connection.',
  disconnect: 'Disconnect requires independently verified connected-action approval.',
  cloudWrites: 'Connected-app write actions require independently verified approval and are currently disabled.',
  gmailDraft: 'Creating Gmail drafts requires independently verified approval and is currently disabled.',
  gmailSend: 'Sending Gmail messages requires independently verified approval and is currently disabled.',
});

function normalizeCapabilities(raw){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||raw.version!==1||raw.readOnlyConnect!==true){
    return Object.freeze({
      version:1,
      readOnlyConnect:false,
      toolkits:Object.freeze([]),
      capabilities:Object.freeze({readOnlyConnect:false,reconnect:false,disconnect:false,cloudWrites:false,gmailDraft:false,gmailSend:false}),
      unsupportedReasons:Object.freeze({...DEFAULT_UNSUPPORTED_REASONS}),
    });
  }
  const toolkits=Object.freeze([...new Set((Array.isArray(raw.toolkits)?raw.toolkits:[]).filter(s=>SUPPORTED_CONNECT_TOOLKITS.includes(s)))]);
  const caps=Object.freeze({readOnlyConnect:raw.capabilities?.readOnlyConnect!==false,reconnect:false,disconnect:false,cloudWrites:false,gmailDraft:false,gmailSend:false});
  const reasons=raw.unsupportedReasons&&typeof raw.unsupportedReasons==='object'?raw.unsupportedReasons:{};
  const pickReason=(k)=>typeof reasons[k]==='string'&&reasons[k].trim()?reasons[k].trim().slice(0,300):DEFAULT_UNSUPPORTED_REASONS[k];
  return Object.freeze({
    version:1,
    readOnlyConnect:toolkits.length>0,
    toolkits,
    capabilities:Object.freeze({
      readOnlyConnect:toolkits.length>0&&caps.readOnlyConnect!==false,
      reconnect:caps.reconnect===true,
      disconnect:caps.disconnect===true,
      cloudWrites:caps.cloudWrites===true,
      gmailDraft:caps.gmailDraft===true,
      gmailSend:caps.gmailSend===true,
    }),
    unsupportedReasons:Object.freeze({
      readOnlyConnect:toolkits.length>0?'':pickReason('readOnlyConnect'),
      reconnect:caps.reconnect===true?'':pickReason('reconnect'),
      disconnect:caps.disconnect===true?'':pickReason('disconnect'),
      cloudWrites:caps.cloudWrites===true?'':pickReason('cloudWrites'),
      gmailDraft:caps.gmailDraft===true?'':pickReason('gmailDraft'),
      gmailSend:caps.gmailSend===true?'':pickReason('gmailSend'),
    }),
  });
}

const cleanSlug = (value) => {
  const slug = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return SLUG.test(slug) ? slug : '';
};

const FEATURED_TTL_MS = 15_000;
function createFlowApps({ request, getAccountKey, store, now = Date.now, connectionAttempts }) {
  const attempts=createFlowAppConnectAttempts(connectionAttempts??{});
  // Switching accounts must never show the previous account's data.
  let cacheKey = '';
  let featuredCache = null;
  let accountEpoch = 0, catalogueEpoch = 0;
  const pendingPages = new Map();
  function invalidateCatalogue() { catalogueEpoch++; featuredCache = null; pendingPages.clear(); }

  const accountKey = () => String(getAccountKey?.() || '');
  const syncAccount = () => {
    const key = accountKey();
    if (key !== cacheKey) {
      cacheKey = key;
      accountEpoch++;
      attempts.clear();
      invalidateCatalogue();
    }
    return key;
  };
  const disabledSet = () => {
    const key = syncAccount();
    return new Set(key ? store.read(key) : []);
  };

  const connectAvailability=slug=>{
    const connectReady=attempts.isReady(slug);
    if(connectReady)return {connectReady,connectBlockReason:null};
    let reason;
    try{reason=connectionAttempts?.unavailableReason?.(slug);}catch{}
    return {connectReady:false,connectBlockReason:['apps_disabled','authorization_not_configured','account_unverified','authorization_unavailable','toolkit_unsupported'].includes(reason)?reason:'authorization_unavailable'};
  };
  const shape = (item, disabled) => {
    const slug = cleanSlug(item.slug) || String(item.slug || '');
    const connectionAttempt=attempts.current(slug);
    const noAuth=item.isNoAuth===true;
    const rawState=['connected','disconnected','pending','unknown','no-auth'].includes(item.connectionState)?item.connectionState:'unknown';
    const connected=rawState==='connected'&&item.connected===true;
    const connectionState=noAuth?'no-auth':rawState==='no-auth'||(rawState==='connected'&&!connected)||(item.connected===true&&!connected)?'unknown':rawState;
    return {
      slug,
      name: String(item.name || slug || ''),
      logo: typeof item.logo === 'string' ? item.logo : '',
      connected: !noAuth&&connected,
      connectionState,
      noAuth,
      disabled: disabled.has(slug),
      // Legacy marker-only deletion is unavailable under independent review.
      disconnectMarker:null,
      ...connectAvailability(slug),
      ...(connectionAttempt&&{connectionAttempt}),
      connectionLabel: !noAuth&&connected && typeof item.accountId === 'string' && /^[a-zA-Z0-9_-]{6,128}$/.test(item.accountId) ? item.accountId.slice(-6) : null,
      ...(!noAuth&&connectionState==='unknown'&&{connectionNote:'Connection could not be uniquely verified. If multiple accounts are connected for this app, contact support before reconnecting.'}),
    };
  };

  async function page({ search = '', cursor = '', slugs = null, refresh = false } = {}) {
    const key = syncAccount();
    if (!key) throw new Error('Sign in to AiMagic to use connected apps.');
    if(refresh===true)invalidateCatalogue();
    const generation = catalogueEpoch;
    const query = new URLSearchParams();
    const q = String(search).trim().slice(0, 100);
    const c = String(cursor);
    if (c.length > 1024) throw new Error('Invalid catalog cursor. Refresh apps.');
    if (q) query.set('search', q);
    if (c) query.set('cursor', c);
    if (Array.isArray(slugs) && slugs.length) query.set('slugs', slugs.join(','));
    const qs = query.toString();
    const pendingKey = JSON.stringify([key, qs]);
    let pending = pendingPages.get(pendingKey);
    if (!pending) {
      pending = Promise.resolve().then(() => {
        if (key !== syncAccount()) throw new Error('The account changed. Refresh apps.');
        if (generation !== catalogueEpoch) throw new Error('The app catalogue changed. Refresh apps.');
        return request(`/v1/composio/toolkits${qs ? `?${qs}` : ''}`);
      }).finally(() => { if (pendingPages.get(pendingKey) === pending) pendingPages.delete(pendingKey); });
      pendingPages.set(pendingKey, pending);
    }
    const res = await pending;
    if (key !== syncAccount()) throw new Error('The account changed. Refresh apps.');
    if (generation !== catalogueEpoch) throw new Error('The account or app catalogue changed. Refresh apps.');
    if(typeof connectionAttempts?.refreshCapability==='function')await connectionAttempts.refreshCapability();
    if(key!==syncAccount()||generation!==catalogueEpoch)throw new Error('The account or app catalogue changed. Refresh apps.');
    const disabled = disabledSet();
    return {
      items: (Array.isArray(res?.items) ? res.items : []).filter((i) => cleanSlug(i?.slug)).map((i) => shape(i, disabled)),
      cursor: res?.cursor || null,
    };
  }

  // Resolve each featured slug against the provider catalog. Missing ones are skipped, never guessed.
  async function featured({ refresh = false } = {}) {
    syncAccount();
    const age = featuredCache ? now() - featuredCache.at : -1;
    if (featuredCache && !refresh && age >= 0 && age < FEATURED_TTL_MS) {
      const disabled = disabledSet();
      return featuredCache.items.map((i) => ({ ...i, ...connectAvailability(i.slug), disabled: disabled.has(i.slug) }));
    }
    const key = syncAccount();
    const generation = catalogueEpoch;
    try {
      const { items } = await page({ slugs: FEATURED });
      if (key !== syncAccount() || generation !== catalogueEpoch) return [];
      const featured = FEATURED.map(slug => items.find(i => i.slug === slug)).filter(Boolean);
      featuredCache = { at: now(), items: featured.map(i => ({ ...i })) };
      return featured;
    } catch {
      if (generation === catalogueEpoch) featuredCache = null;
      return [];
    }
  }

  // Only the main-process exact attempt broker may launch OAuth. The legacy
  // main caller does not receive a URL or a truthy handle when this capability
  // is absent. The shared IPC/renderer adapter must use the typed result.
  async function connect(slugInput) {
    const slug=cleanSlug(slugInput);
    if(!slug)throw new Error('Invalid app.');
    const owner=syncAccount();
    if(!owner)throw new Error('Sign in to AiMagic to use connected apps.');
    const before=accountEpoch;
    if(typeof connectionAttempts?.refreshCapability==='function')await connectionAttempts.refreshCapability();
    if(owner!==syncAccount()||before!==accountEpoch)throw new Error('The account changed. Refresh apps.');
    if(!attempts.isReady(slug))throw Object.assign(new Error('Verified connected-app authorization is not available.'),{code:'COMPOSIO_CONNECTION_VERIFIER_REQUIRED'});
    const generation=accountEpoch;
    invalidateCatalogue();
    try{
      const result=await attempts.connect(slug);
      if(owner!==syncAccount()||generation!==accountEpoch||result.state==='account_changed')throw new Error('The account changed. Refresh apps.');
      return result;
    }finally{if(owner===syncAccount()&&generation===accountEpoch)invalidateCatalogue();}
  }
  async function connectionStatus(handle){
    const owner=syncAccount(),generation=accountEpoch;
    const result=await attempts.status(handle);
    if(owner!==syncAccount()||generation!==accountEpoch)return {state:'account_changed',message:'The account changed. Refresh apps.'};
    if(['verified_active','already_connected','closed_verified'].includes(result.state))invalidateCatalogue();
    return result;
  }
  function connectionAttempt(slugInput){syncAccount();const slug=cleanSlug(slugInput);return slug?attempts.current(slug):null;}
  function cancelConnection(handle){syncAccount();return attempts.cancel(handle);}
  async function resumeConnection(handle){
    const owner=syncAccount(),generation=accountEpoch;
    const result=await attempts.resume(handle);
    if(owner!==syncAccount()||generation!==accountEpoch)return {state:'account_changed',message:'The account changed. Refresh apps.'};
    if(['verified_active','already_connected','closed_verified'].includes(result.state))invalidateCatalogue();
    return result;
  }
  // A displayed target marker is not independent human approval. Never call
  // the old disconnect route; a separately reviewed launcher must own it.
  async function disconnect(){
    throw Object.assign(new Error('Disconnect requires independently verified connected-action approval.'),{code:'COMPOSIO_APPROVAL_PROTOCOL_REQUIRED'});
  }

  // Local only. Leaves the server connection (and CoatCard) untouched.
  function setDisabled(slugInput, disabled) {
    const slug = cleanSlug(slugInput);
    const key = syncAccount();
    if (!slug || !key) throw new Error('Invalid app.');
    const set = disabledSet();
    if (disabled) set.add(slug); else set.delete(slug);
    store.write(key, [...set].sort());
    return { slug, disabled: !!disabled };
  }

  // Used by the action handler (phase 2) so a disabled app is blocked even if the model asks for it.
  function isDisabled(slugInput) {
    const slug = cleanSlug(slugInput);
    return !!slug && disabledSet().has(slug);
  }

  async function capabilities({ refresh = false } = {}) {
    const key = syncAccount();
    if (!key) throw new Error('Sign in to AiMagic to use connected apps.');
    if (refresh && typeof connectionAttempts?.refreshCapability === 'function') {
      await connectionAttempts.refreshCapability();
    }
    if(key!==syncAccount())throw new Error('The account changed. Refresh apps.');
    let raw = null;
    try { raw = connectionAttempts?.getCapabilities?.() ?? null; } catch { raw = null; }
    return normalizeCapabilities(raw);
  }

  // Sign-out: drop every cached connection. The disable list stays on disk, keyed by account.
  function clear() {
    cacheKey = '';
    accountEpoch++;
    attempts.clear();
    invalidateCatalogue();
  }

  // One fresh preference read for a batch of synchronous discovery checks.
  // Mutating actions continue to recheck isDisabled before execution.
  return { page,featured,capabilities,connect,connectionStatus,connectionAttempt,cancelConnection,resumeConnection,disconnect,setDisabled,isDisabled,disabledSnapshot:disabledSet,clear };
}

module.exports = { FEATURED, SUPPORTED_CONNECT_TOOLKITS, cleanSlug, safeConnectUrl, normalizeCapabilities, createFlowApps };
