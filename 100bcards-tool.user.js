// ==UserScript==
// @name         100bcards 挂机与存档工具
// @namespace    local.100bcards.tool
// @version      1.1.0
// @description  领取卡包、开箱、开包、调整权重与编辑本地存档
// @match        https://100bcards.com/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

const archiveToolBridge = () => {
  const toolConfig = window.__archiveToolConfig && typeof window.__archiveToolConfig === 'object'
    ? window.__archiveToolConfig
    : {};

  const toolClone = value => {
    if (value === undefined) return undefined;
    return JSON.parse(JSON.stringify(value));
  };

  const toolWeights = (value, names) => {
    const source = Array.isArray(value)
      ? value
      : value && typeof value === 'object'
        ? names.map(name => value[name])
        : null;
    if (!source || source.length !== names.length) return null;
    const result = source.map(Number);
    if (result.some(value => !Number.isFinite(value) || value < 0)) return null;
    if (result.reduce((sum, value) => sum + value, 0) <= 0) return null;
    return result;
  };

  const toolDrawNames = ['N', 'R', 'SR', 'SSR', 'UR'];
  const toolChestNames = ['base', 'normal', 'blue', 'purple', 'gold'];
  const toolChestValues = value => {
    const weights = toolWeights(value, toolChestNames);
    if (!weights) return null;
    const total = weights.reduce((sum, item) => sum + item, 0);
    return weights.map(item => item * 100 / total);
  };
  let toolDrawWeights = toolWeights(toolConfig.drawWeights, toolDrawNames);
  let toolChestWeights = toolChestValues(toolConfig.chestWeights);

  const toolApplyLevelNative = applyLevel;
  applyLevel = function toolApplyLevel() {
    toolApplyLevelNative();
    if (toolDrawWeights) BASE_CARD_WEIGHTS.splice(0, 5, ...toolDrawWeights);
  };

  const toolApplyWeights = () => {
    if (toolDrawWeights) BASE_CARD_WEIGHTS.splice(0, 5, ...toolDrawWeights);
    if (toolChestWeights) {
      CHEST_ODDS.splice(0, CHEST_ODDS.length, ...toolChestNames.map((name, index) => [name, toolChestWeights[index]]));
    }
  };
  toolApplyWeights();

  const toolSettleView = () => {
    clearTimeout(batchTimer);
    batchTimer = 0;
    batchOpening = false;
    opening = false;
    swapping = false;
    progress = 0;
    stage.classList.remove('opening', 'swapping');
    pouch.removeAttribute('aria-busy');
    pack3d.flyStart = 0;
    grip = null;
    pending = savedPending();
    revealQueue = [];
    revealTotal = 1;
    endCeremony();
    if (screen !== 'home') show('home');
    syncCurrentPack();
    renderPile();
    shownFromSave();
    renderLevel();
    renderChest();
    counters();
    updateMarketDot();
  };

  let toolLevelConfirmations = 0;
  const toolConfirmLevel = () => {
    if (levelDialog.hidden) return;
    levelDialog.querySelector('#levelDialogOk')?.click();
    if (levelDialog.hidden) toolLevelConfirmations++;
  };
  const toolLevelObserver = new MutationObserver(toolConfirmLevel);
  const toolSetAutoConfirmLevel = enabled => {
    if (enabled) {
      toolLevelObserver.observe(levelDialog, { attributes: true, attributeFilter: ['hidden'], childList: true, subtree: true });
      toolConfirmLevel();
    } else {
      toolLevelObserver.disconnect();
    }
  };

  const toolBusy = () => opening || batchOpening || chestBusy || swapping || grip || progress > 0 || dialog.open || !levelDialog.hidden;
  const toolPendingConflict = () => Boolean(save.pending || pending);

  const toolPackDetails = key => ({
    key,
    count: save.packs[key] ?? 0,
    cards: packCards(key),
    name: packKind(key).name,
    shelf: shelfOf(key),
    tiers: packTiers(key),
  });

  const toolPackCatalog = () => Object.keys(PACK_KINDS).flatMap(kind => {
    const sizes = PACK_KINDS[kind].famous ? [1] : [1, 3, 5, 10];
    return sizes.map(cards => `${kind}:${cards}`)
      .filter(validPackKey)
      .map(key => ({ key, name: packKind(key).name, cards: packCards(key) }));
  });

  const toolSummary = () => {
    const inventory = ownedPacks().map(toolPackDetails);
    return {
      inventory,
      packCount: inventory.reduce((sum, pack) => sum + pack.count, 0),
      chests: save.chests ?? 0,
      level: toolClone(save.level),
      draws: save.draws,
      cards: save.keys.length,
      favorites: save.favorites.length,
      currentPack: save.currentPack,
      pending: save.pending ? { pack: save.pending.pack, cards: save.pending.cards?.slice() ?? [] } : null,
      market: toolClone(save.market),
      pity: toolClone(save.pity),
      pitySR: toolClone(save.pitySR),
      urPity: save.urPity,
      drawWeights: toolDrawWeights ? toolDrawWeights.slice() : BASE_CARD_WEIGHTS.slice(),
      chestWeights: toolChestWeights ? toolChestWeights.slice() : CHEST_ODDS.map(([, weight]) => weight),
      screen,
    };
  };

  const toolGetSave = () => toolClone(save);

  const toolReplaceSave = value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { ok: false, reason: 'save must be an object' };
    }
    if (toolBusy()) return { ok: false, reason: 'page is busy' };
    try {
      chargeEpoch++;
      chargeQueue.length = 0;
      activeChargeItems.length = 0;
      dockCharges.length = 0;
      fastTrophyItems.length = 0;
      fastTrophyRunning = false;
      trophyUpgradePending = false;
      chargeBusy = false;
      clearTimeout(trophyFlushTimer);
      clearTrophyText();
      localStorage.setItem(STORE, JSON.stringify(toolClone(value)));
      save = load();
      pending = savedPending();
      revealQueue = [];
      revealTotal = 1;
      toolApplyWeights();
      storeSave();
      toolSettleView();
      return { ok: true, save: toolGetSave(), summary: toolSummary() };
    } catch (error) {
      return { ok: false, reason: String(error) };
    }
  };

  const toolSetPack = (key, count) => {
    if (!validPackKey(key)) return { ok: false, reason: 'invalid pack key' };
    if (!Number.isSafeInteger(count) || count < 0) return { ok: false, reason: 'count must be a non-negative safe integer' };
    if (toolBusy()) return { ok: false, reason: 'page is busy' };
    if (toolPendingConflict()) return { ok: false, reason: 'pending pack must be opened first' };
    if (count) save.packs[key] = count;
    else delete save.packs[key];
    if (!save.packs[save.currentPack] && save.currentPack === key) save.currentPack = ownedPacks()[0] ?? key;
    storeSave();
    toolSettleView();
    return { ok: true, pack: toolPackDetails(key), summary: toolSummary() };
  };

  const toolSetChests = count => {
    if (!Number.isSafeInteger(count) || count < 0) return { ok: false, reason: 'count must be a non-negative safe integer' };
    if (toolBusy()) return { ok: false, reason: 'page is busy' };
    if (toolPendingConflict()) return { ok: false, reason: 'pending pack must be opened first' };
    save.chests = count;
    storeSave();
    renderChest();
    return { ok: true, chests: save.chests, summary: toolSummary() };
  };

  const toolSetLevel = level => {
    if (!Number.isSafeInteger(level) || level < 1) return { ok: false, reason: 'level must be a positive safe integer' };
    if (toolBusy()) return { ok: false, reason: 'page is busy' };
    if (toolPendingConflict()) return { ok: false, reason: 'pending pack must be opened first' };
    save.level.lv = level;
    save.level.charge = Math.max(0, Math.min(9, Number(save.level.charge) || 0));
    save.level.tints = Array.isArray(save.level.tints) ? save.level.tints.slice(0, save.level.charge) : [];
    applyLevel();
    storeSave();
    toolSettleView();
    return { ok: true, level: toolClone(save.level), summary: toolSummary() };
  };

  const toolConfigure = value => {
    if (!value || typeof value !== 'object') return { ok: false, reason: 'config must be an object' };
    const hasDraw = Object.prototype.hasOwnProperty.call(value, 'drawWeights');
    const hasChest = Object.prototype.hasOwnProperty.call(value, 'chestWeights');
    const draw = hasDraw ? (value.drawWeights === null ? null : toolWeights(value.drawWeights, toolDrawNames)) : toolDrawWeights;
    const chest = hasChest ? (value.chestWeights === null ? null : toolChestValues(value.chestWeights)) : toolChestWeights;
    if (hasDraw && value.drawWeights !== null && !draw) return { ok: false, reason: 'invalid drawWeights' };
    if (hasChest && value.chestWeights !== null && !chest) return { ok: false, reason: 'invalid chestWeights' };
    toolDrawWeights = draw;
    toolChestWeights = chest;
    toolConfig.drawWeights = draw ? draw.slice() : null;
    toolConfig.chestWeights = chest ? chest.slice() : null;
    window.__archiveToolConfig = toolConfig;
    toolApplyWeights();
    applyLevel();
    return { ok: true, drawWeights: toolDrawWeights?.slice() ?? BASE_CARD_WEIGHTS.slice(), chestWeights: toolChestWeights?.slice() ?? CHEST_ODDS.map(([, weight]) => weight) };
  };

  const toolClaimAll = () => {
    if (toolBusy()) return { ok: false, reason: 'page is busy' };
    if (toolPendingConflict()) return { ok: false, reason: 'pending pack must be opened first' };
    const state = marketState();
    const claimed = [];
    if (!goldTaken(state)) {
      state.goldClaimLevel = goldNeed(state);
      save.packs[MARKET_FREE] = (save.packs[MARKET_FREE] ?? 0) + 1;
      claimed.push(MARKET_FREE);
      trophyBump('market');
    }
    if (!baseLeft(state)) {
      state.baseAt = Date.now();
      save.packs[BASE_GIFT] = (save.packs[BASE_GIFT] ?? 0) + BASE_GIFT_N;
      claimed.push(`${BASE_GIFT}x${BASE_GIFT_N}`);
      trophyBump('market');
    }
    for (let index = 0; index < state.offers.length; index++) {
      const key = state.offers[index];
      if (!key || state.claimed.includes(index)) continue;
      state.claimed.push(index);
      const kind = key.split(':')[0];
      if ((kind === 'past' || kind === 'namesake') && !save.freeUsed.includes(kind)) save.freeUsed.push(kind);
      save.packs[key] = (save.packs[key] ?? 0) + 1;
      claimed.push(key);
      trophyBump('market');
    }
    storeSave();
    if (screen === 'market') renderMarket(state);
    toolSettleView();
    return { ok: true, claimed, count: claimed.length, summary: toolSummary() };
  };

  const toolOpenChests = (limit = 500) => {
    if (toolBusy()) return { ok: false, reason: 'page is busy' };
    if (toolPendingConflict()) return { ok: false, reason: 'pending pack must be opened first' };
    if (!Number.isSafeInteger(limit) || limit < 0) return { ok: false, reason: 'limit must be a non-negative safe integer' };
    shownFromSave();
    const count = Math.min(Math.max(0, save.chests ?? 0), limit, 500);
    const byPack = {};
    for (let index = 0; index < count; index++) {
      const key = chestPack();
      save.chests--;
      save.packs[key] = (save.packs[key] ?? 0) + 1;
      byPack[key] = (byPack[key] ?? 0) + 1;
    }
    storeSave();
    toolSettleView();
    return { ok: true, opened: count, remaining: save.chests, byPack, summary: toolSummary() };
  };

  const toolOpenable = key => (save.packs[key] ?? 0) > 0;

  const toolCleanName = value => typeof value === 'string' ? value.trim().slice(0, 20) : '';
  const toolNameForPack = () => {
    const chosen = toolCleanName(toolConfig.nameInput);
    if (chosen) return chosen;
    const sample = list => list[Math.floor(Math.random() * list.length)];
    const family = '林陈李周沈许陆苏顾江叶宋谢白温程';
    const middle = '清云思安景星明雨知望若书言亦映初';
    const given = '川和宁岚舟远溪然时阳平秋晨音青文';
    const used = new Set(Object.values(namePackKind() === 'past' ? save.pastLives ?? {} : save.nameOverrides ?? {}));
    let name;
    for (let tries = 0; tries < 16; tries++) {
      name = sample(family) + sample(middle) + sample(given);
      if (!used.has(name)) break;
    }
    return name;
  };

  const toolSubmitNameDialog = () => {
    if (!dialog.open || !namePackKind()) return '';
    const input = dialog.querySelector('#pastInput');
    const confirm = dialog.querySelector('[data-past]');
    if (!input || !confirm) return '';
    input.value = toolCleanName(input.value) || toolNameForPack();
    confirm.click();
    return dialog.open ? '' : input.value;
  };

  const toolChoosePack = () => {
    const prepared = save.pending?.pack;
    const selected = save.currentPack;
    const key = [prepared, selected].find(toolOpenable) ?? ownedPacks().find(toolOpenable);
    if (!key) return null;
    if (key !== selected) {
      save.currentPack = key;
      storeSave();
      syncCurrentPack();
    }
    return key;
  };

  const toolOpenOne = () => {
    toolConfirmLevel();
    const submittedName = toolSubmitNameDialog();
    if (toolBusy()) return { ok: false, reason: 'page is busy' };
    if (screen === 'result') toolSettleView();
    if (screen !== 'home') show('home');
    const pack = toolChoosePack();
    if (!pack) return { ok: false, reason: 'no openable pack' };
    try {
      const isNamePack = Boolean(namePackKind());
      if (isNamePack) {
        const prepared = save.pending?.pack === pack ? save.pending : save.parked?.[pack];
        pastName = toolCleanName(prepared?.name) || submittedName || toolNameForPack();
      }
      createPending();
      if (!pending || !save.pending || save.pending.pack !== pack) return { ok: false, reason: 'pack needs a name or is pending' };
      if (isNamePack && !save.pending.name) save.pending.name = pastName;
      const levelBeforeOpen = levelShown.lv;
      const person = collectPendingPack(true);
      const people = [person, ...revealQueue];
      const cards = people.map(card => ({ key: personKey(card), name: card.name, tier: card.tier, score: card.score, age: card.age }));
      pending = null;
      revealQueue = [];
      toolSettleView();
      if (levelShown.lv > levelBeforeOpen) {
        levelFrom ??= levelBeforeOpen;
        levelUpDialog();
      }
      return { ok: true, pack, cards, count: cards.length, summary: toolSummary() };
    } catch (error) {
      return { ok: false, reason: String(error) };
    }
  };

  window.__archiveBridge = {
    summary: toolSummary,
    packCatalog: toolPackCatalog,
    getSave: toolGetSave,
    replaceSave: toolReplaceSave,
    setPack: toolSetPack,
    setChests: toolSetChests,
    setLevel: toolSetLevel,
    configure: toolConfigure,
    claimAll: toolClaimAll,
    confirmLevel: toolConfirmLevel,
    setAutoConfirmLevel: toolSetAutoConfirmLevel,
    levelConfirmations: () => toolLevelConfirmations,
    openChests: toolOpenChests,
    openOne: toolOpenOne,
  };
};
const BRIDGE_SOURCE = `(${archiveToolBridge.toString()})();`;

const patchGameSource = (() => {
/**
 * Patch the inline game IIFE used by 100bcards.com.
 *
 * The caller supplies the main inline JavaScript body and a bridge body. The
 * bridge is inserted into the same IIFE, so it can reach the game's lexical
 * state and functions while remaining outside the page's public global scope.
 *
 * drawWeights is a relative five-number vector in N/R/SR/SSR/UR order. It
 * selects the first tier for each top-level pack draw. The game's candidate,
 * owned-card, region, drama, and age filters continue to choose the person.
 * Custom weights enable the native UR preservation path, so an all-UR vector
 * keeps an ordinary pack at UR when the primary candidate pool is thin.
 * Famous packs retain their regular person pools and use the configured UR
 * share for their separate UR pool. chestWeights is a relative vector in
 * base/normal/blue/purple/gold order and controls chest category selection.
 */
function patchGameSource(source, bridgeSource) {
  if (typeof source !== 'string' || source.trim().length === 0) {
    throw new TypeError('source must be a non-empty inline JavaScript string');
  }
  if (typeof bridgeSource !== 'string') {
    throw new TypeError('bridgeSource must be a JavaScript string');
  }

  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  let work = source.replace(/\r\n/g, '\n');
  const body = work.trim();

  if (!body.startsWith('(()=>{')) {
    throw new Error('main IIFE start anchor is missing');
  }
  if (!body.endsWith('})();')) {
    throw new Error('main IIFE end anchor is missing');
  }
  if (work.includes('/* archive-tool-bridge */')) {
    throw new Error('source already contains the archive tool bridge marker');
  }

  const countExact = (text, needle) => {
    let count = 0;
    let at = 0;
    while ((at = text.indexOf(needle, at)) !== -1) {
      count += 1;
      at += needle.length;
    }
    return count;
  };

  const replaceExactOnce = (needle, replacement, label) => {
    const count = countExact(work, needle);
    if (count !== 1) {
      throw new Error(`${label} anchor count ${count}, expected 1`);
    }
    work = work.replace(needle, replacement);
  };

  const storageCount = countExact(work, 'localStorage');
  if (storageCount < 1) {
    throw new Error('localStorage anchor is missing');
  }

  const baseWeightsAnchor = 'const BASE_CARD_WEIGHTS=[1000,500,100,10,1];';
  const rollTierAnchor = [
    'function rollCardTier(weights=BASE_CARD_WEIGHTS,rng=Math.random){',
    '  return weighted(weights.map((weight,tier)=>[weight,tier]),rng);',
    '}',
  ].join('\n');
  const famousPoolAnchor = '  const pool=rng()<kind.famous.urChance?ur:regular;';
  const chestOddsAnchor = "const CHEST_ODDS=[['base',60],['normal',20],['blue',10],['purple',5],['gold',5]];";
  const chestBodyAnchor = [
    '  let x=Math.random()*100,cat=\'base\';',
    '  for(const [c,w] of CHEST_ODDS){if((x-=w)<0){cat=c;break;}}',
  ].join('\n');
  const drawFromPackAnchor = 'function drawFromPack(key,state=save.drama,lv=save.level.lv){';
  const drawFromPackEndAnchor = [
    '  return got;',
    '}',
    '// Bookkeeping for one collected card; finishPack replays exactly what createPending simulated.',
  ].join('\n');

  replaceExactOnce(baseWeightsAnchor, `${baseWeightsAnchor}\n${[
    '// drawWeights uses the order N, R, SR, SSR, UR and keeps relative weights.',
    '// chestWeights uses the order base, normal, blue, purple, gold.',
    'const archiveToolWeightConfig=field=>{',
    '  const value=window.__archiveToolConfig?.[field];',
    '  if(!Array.isArray(value)||value.length!==5)return null;',
    '  const out=value.map(Number);',
    '  const total=out.reduce((sum,value)=>sum+value,0);',
    '  if(out.some(v=>!Number.isFinite(v)||v<0)||!Number.isFinite(total)||total<=0)return null;',
    '  return out;',
    '};',
    'const archiveToolHasDrawOverride=()=>archiveToolWeightConfig(\'drawWeights\')!==null;',
    'const archiveToolDrawWeights=(weights,topLevel)=>{',
    '  if(!topLevel)return weights;',
    '  const tuned=archiveToolWeightConfig(\'drawWeights\');',
    '  return tuned??weights;',
    '};',
    'const archiveToolFamousUrChance=()=>{',
    '  const tuned=archiveToolWeightConfig(\'drawWeights\');',
    '  if(!tuned)return null;',
    '  const total=tuned.reduce((sum,value)=>sum+value,0);',
    '  return total>0?Math.min(1,Math.max(0,tuned[4]/total)):null;',
    '};',
    'const archiveToolChestWeights=()=>{',
    '  const original=CHEST_ODDS;',
    '  const value=window.__archiveToolConfig?.chestWeights;',
    '  if(!Array.isArray(value)||value.length!==5)return {items:original,total:100};',
    '  const out=value.map(Number);',
    '  const total=out.reduce((sum,value)=>sum+value,0);',
    '  if(out.some(v=>!Number.isFinite(v)||v<0)||!Number.isFinite(total)||total<=0)return {items:original,total:100};',
    '  const items=original.map(([name],index)=>[name,out[index]]);',
    '  return {items,total};',
    '};',
    'let archiveToolDrawDepth=0,archiveToolTierRollUsed=false;',
    'function archiveToolWithDrawScope(run){',
    '  const outer=archiveToolDrawDepth===0;',
    '  if(outer)archiveToolTierRollUsed=false;',
    '  archiveToolDrawDepth++;',
    '  try{return run();}finally{archiveToolDrawDepth--;}',
    '}',
    'function archiveToolTopLevelTierWeights(weights){',
    '  if(archiveToolDrawDepth!==1||archiveToolTierRollUsed)return weights;',
    '  archiveToolTierRollUsed=true;',
    '  return archiveToolDrawWeights(weights,true);',
    '}',
  ].join('\n')}`, 'BASE_CARD_WEIGHTS');

  replaceExactOnce(rollTierAnchor, [
    'function rollCardTier(weights=BASE_CARD_WEIGHTS,rng=Math.random){',
    '  const tuned=archiveToolTopLevelTierWeights(weights);',
    '  return weighted(tuned.map((weight,tier)=>[weight,tier]),rng);',
    '}',
  ].join('\n'), 'rollCardTier');

  replaceExactOnce(famousPoolAnchor, [
    '  const configuredUrChance=archiveToolFamousUrChance();',
    '  const pool=rng()<(configuredUrChance??kind.famous.urChance)?ur:regular;',
  ].join('\n'), 'famous pool');

  replaceExactOnce(chestOddsAnchor, `${chestOddsAnchor}\n${[
    'const archiveToolResolvedChestOdds=()=>archiveToolChestWeights();',
  ].join('\n')}`, 'CHEST_ODDS');

  replaceExactOnce(chestBodyAnchor, [
    '  const archiveToolChest=archiveToolResolvedChestOdds();',
    '  let x=Math.random()*archiveToolChest.total,cat=\'base\';',
    '  for(const [c,w] of archiveToolChest.items){if((x-=w)<0){cat=c;break;}}',
  ].join('\n'), 'chestPack');

  replaceExactOnce(drawFromPackAnchor, 'function archiveToolDrawFromPackOriginal(key,state=save.drama,lv=save.level.lv){', 'drawFromPack');

  replaceExactOnce('  if(!save.draws&&!save.keys.length){', '  if(!archiveToolHasDrawOverride()&&!save.draws&&!save.keys.length){', 'first-card guard');

  replaceExactOnce('  const keepUR=weights!==baseWeights;', '  const keepUR=weights!==baseWeights||archiveToolHasDrawOverride();', 'UR fallback guard');

  replaceExactOnce(drawFromPackEndAnchor, [
    '  return got;',
    '}',
    'function drawFromPack(key,state=save.drama,lv=save.level.lv){',
    '  return archiveToolWithDrawScope(()=>archiveToolDrawFromPackOriginal(key,state,lv));',
    '}',
    '// Bookkeeping for one collected card; finishPack replays exactly what createPending simulated.',
  ].join('\n'), 'drawFromPack wrapper');

  work = work.replace(/\blocalStorage\b/g, 'window.__archiveToolStorage');

  const bridge = bridgeSource
    .replace(/\r\n/g, '\n')
    .replace(/\blocalStorage\b/g, 'window.__archiveToolStorage')
    .trim();
  if (bridge.includes('</script')) {
    throw new Error('bridgeSource contains a script-closing tag');
  }
  const outerEnd = work.lastIndexOf('\n})();');
  if (outerEnd < 0 || work.slice(outerEnd).trim() !== '})();') {
    throw new Error('outer IIFE closing anchor is ambiguous');
  }
  const bridgeBlock = bridge.length
    ? `\n/* archive-tool-bridge */\n${bridge}\n`
    : '\n/* archive-tool-bridge */\n';
  work = `${work.slice(0, outerEnd)}${bridgeBlock}${work.slice(outerEnd)}`;

  return newline === '\n' ? work : work.replace(/\n/g, newline);
}

return patchGameSource;
})();

const SAVE_KEY = 'human-archive-pixel-2';
const DRAFT_KEY = '100bcards-tool:draft';
const OPTIONS_KEY = '100bcards-tool:options';
const BACKUP_KEY = '100bcards-tool:backup';
const SESSION = '__100bcardsToolSession';
const TOOL_VERSION = '1.1.0';
const CHEST_DEFAULTS = [60, 20, 10, 5, 5];

function parse(value, fallback = null) {
  try { return value === null ? fallback : JSON.parse(value); }
  catch { return fallback; }
}

function validateSave(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !Array.isArray(value.keys) || !value.packs || typeof value.packs !== 'object' ||
      Array.isArray(value.packs) || !value.level || typeof value.level !== 'object') {
    throw new Error('请使用包含 keys、packs 和 level 的完整游戏存档');
  }
  return value;
}

function validInt(input, min, max) {
  const value = Number(input.value);
  if (!input.value || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error('请输入 ' + min + ' 至 ' + max + ' 范围内的整数');
  }
  return value;
}

function parseWeights(value) {
  if (!value.trim()) return null;
  const parts = value.trim().split(/[,，\s]+/);
  const weights = parts.map(Number);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (weights.length !== 5 || weights.some(weight => !Number.isFinite(weight) || weight < 0) ||
      !Number.isFinite(total) || total <= 0) throw new Error('每组权重需要 5 个非负数字，总和大于 0');
  return weights;
}

function renderControl(root) {
  root.innerHTML = [
    '<style>',
    ':host{all:initial;font:13px/1.5 system-ui,sans-serif;color:#eeeafc}',
    '*{box-sizing:border-box} [hidden]{display:none!important}',
    'aside{width:min(360px,calc(100vw - 24px));max-height:calc(100dvh - 24px);overflow:auto;background:#211b31;border:1px solid #49405e;border-radius:12px;padding:13px;box-shadow:0 8px 32px #120e255e;color:#eeeafc;color-scheme:dark}',
    'aside.min{width:auto} header,.row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}',
    'header{justify-content:space-between} h2{font-size:15px;margin:0;color:#faf4e8}',
    'button,input,select,textarea{font:inherit;border:1px solid #574d6c;border-radius:6px;background:#322a43;color:#fff;padding:5px 7px}',
    'button{cursor:pointer} button:hover{background:#4a3d63} button:disabled{opacity:.55;cursor:default}',
    'button.primary{background:#e8c990;border-color:#e8c990;color:#261d32;font-weight:650} button.primary:hover{background:#f1d6a1}',
    'button.quiet{padding:2px 6px;background:transparent} input[type=number]{width:84px}',
    'select{max-width:100%;flex:1} input[type=checkbox]{accent-color:#e8c990;vertical-align:middle}',
    'summary{cursor:pointer;color:#f4e5c6;font-weight:650} .row{margin:7px 0}',
    'details{padding:7px 0;border-top:1px solid #463d58} details > label{display:block;margin-top:5px}',
    'label.full > input,textarea{display:block;width:100%;margin-top:4px}',
    'textarea{height:155px;resize:vertical;font:11px/1.4 ui-monospace,monospace}',
    '#stats,#status{display:block;margin:8px 0;padding:7px;border-radius:6px;background:#2d253e;white-space:pre-line;overflow-wrap:anywhere}',
    '#status{color:#f3d5a0} small{color:#d8cfe8} #file{display:none}',
    '</style>',
    '<aside class="min" aria-label="1000亿分之一挂机工具">',
    '<header><h2 id="title" hidden>1000亿分之一 · 挂机工具 v' + TOOL_VERSION + '</h2>',
    '<button id="toggle" class="primary" type="button">挂机工具</button></header>',
    '<section id="controls" hidden>',
    '<p id="stats">等待启动</p>',
    '<div class="row"><button id="activate" class="primary">打开工具</button><button id="close" hidden>回到原版</button></div>',
    '<div id="ready" hidden>',
    '<div class="row"><button id="run" class="primary">开始挂机</button><label>间隔（毫秒） <input id="interval" type="number" min="150" max="60000" value="700"></label></div>',
    '<div class="row"><label><input id="autoClaim" type="checkbox" checked>领包</label><label><input id="autoChest" type="checkbox" checked>开箱</label><label><input id="autoOpen" type="checkbox" checked>开包</label></div>',
    '<div class="row"><button id="claim">领可用包</button><button id="chests">开箱</button><button id="open">开一包</button></div>',
    '<details><summary>特殊包设置</summary>',
    '<label class="full">前世回忆包和同名之缘包使用的名字<input id="nameInput" type="text" maxlength="20" placeholder="留空自动生成名字" autocomplete="off"></label></details>',
    '<details><summary>数量与等级</summary>',
    '<div class="row"><select id="pack" aria-label="卡包"></select><input id="count" type="number" min="0" max="1000000" value="10" aria-label="卡包数量"><button id="setPack">设数量</button></div>',
    '<div class="row"><label>宝箱 <input id="chestCount" type="number" min="0" max="1000000" value="10"></label><button id="setChests">设宝箱</button></div>',
    '<div class="row"><label>等级 <input id="level" type="number" min="1" max="1000000" value="20"></label><button id="setLevel">设等级</button></div></details>',
    '<details><summary>抽取权重</summary>',
    '<label class="full">卡片 N / R / SR / SSR / UR<input id="drawWeights" placeholder="留空使用原版"></label>',
    '<label class="full">宝箱 基础 / 普通 / 蓝 / 紫 / 金<input id="chestWeights" placeholder="60,20,10,5,5"></label>',
    '<div class="row"><button id="ur">全 UR 权重</button><button id="defaults">还原原版</button><button id="weights" class="primary">应用权重</button></div>',
    '<small>相对权重。名人包采用 UR 占比，其余人物由原生卡池决定。</small></details>',
    '<details><summary>存档与恢复</summary>',
    '<textarea id="saveJson" aria-label="存档 JSON" spellcheck="false"></textarea>',
    '<div class="row"><button id="read">读取 JSON</button><button id="write">应用 JSON</button><button id="export">导出</button><button id="import">导入</button></div>',
    '<input id="file" type="file" accept=".json,application/json">',
    '<div class="row"><button id="sync" class="primary">写回原网页</button><button id="backup">导出原版备份</button><button id="reset">重新读取原版</button></div>',
    '<small>工具自动保存独立副本。写回时先备份原版进度。</small></details>',
    '</div><output id="status" role="status">打开工具以读取本地存档</output></section></aside>',
  ].join('\n');
}

async function launchTool() {
  if (window.top !== window || document.getElementById('100bcards-tool-root')) return;
  const host = document.createElement('div');
  host.id = '100bcards-tool-root';
  host.style.cssText = 'position:fixed;top:12px;right:12px;z-index:2147483647';
  const root = host.attachShadow({ mode: 'open' });
  renderControl(root);

  const byId = id => root.getElementById(id);
  const status = message => { byId('status').textContent = message; };
  const options = parse(localStorage.getItem(OPTIONS_KEY), {});
  const weightConfig = {
    drawWeights: Array.isArray(options?.drawWeights) ? options.drawWeights : null,
    chestWeights: Array.isArray(options?.chestWeights) ? options.chestWeights : null,
    nameInput: typeof options?.nameInput === 'string' ? options.nameInput.trim().slice(0, 20) : '',
  };
  let baseline = localStorage.getItem(SAVE_KEY);
  let draft = parse(localStorage.getItem(DRAFT_KEY));
  let frame = null;
  let bridge = null;
  let operation = false;
  let running = false;
  let timer = 0;
  let storageError = null;
  let writes = 0;
  let packKey = '';
  const autoOptions = ['autoClaim', 'autoChest', 'autoOpen'];
  const counters = { claimed: 0, chests: 0, opened: 0 };

  const storage = {
    getItem(key) {
      if (key === SAVE_KEY) return draft?.value ?? baseline;
      return localStorage.getItem(key);
    },
    setItem(key, value) {
      if (key !== SAVE_KEY) return localStorage.setItem(key, value);
      const next = { value: String(value), baseline: draft ? draft.baseline : baseline };
      draft = next;
      try {
        localStorage.setItem(DRAFT_KEY, JSON.stringify(next));
        writes++;
        storageError = null;
      } catch (error) {
        storageError = error;
      }
    },
    removeItem(key) {
      if (key !== SAVE_KEY) return localStorage.removeItem(key);
      draft = { value: null, baseline };
      localStorage.removeItem(DRAFT_KEY);
    },
  };

  function setCollapsed(value) {
    root.querySelector('aside').classList.toggle('min', value);
    byId('controls').hidden = value;
    byId('title').hidden = value;
    byId('toggle').textContent = value ? '挂机工具' : '收起';
  }

  function refresh() {
    byId('ready').hidden = !bridge;
    byId('activate').hidden = Boolean(frame);
    byId('close').hidden = !bridge;
    byId('run').textContent = running ? '停止挂机' : '开始挂机';
    if (!bridge) return;
    const data = bridge.summary();
    byId('stats').textContent =
      '等级 ' + data.level.lv + '  ·  开包 ' + data.draws + '  ·  卡片 ' + data.cards +
      '\n库存 ' + data.packCount + ' 包  ·  宝箱 ' + data.chests +
      (data.pending ? '\n预抽卡包 ' + data.pending.pack : '');
    if (storageError) throw new Error('工具存档写入失败。请先导出当前 JSON。');
  }

  function regularSave() {
    const value = bridge.getSave();
    return validateSave(value);
  }

  function checkResult(result) {
    if (result?.ok) return result;
    const phrases = {
      'page is busy': '等待游戏动画结束或关闭游戏弹窗后重试',
      'pending pack must be opened first': '先开完已经预抽的卡包',
      'invalid pack key': '请从卡包下拉框选择一种卡包',
      'no openable pack': '当前库存里没有可自动打开的包',
    };
    throw new Error(phrases[result?.reason] || result?.reason || '操作遇到异常');
  }

  function syncDraft() {
    const current = localStorage.getItem(SAVE_KEY);
    const expected = draft ? draft.baseline : baseline;
    if (expected !== current) {
      throw new Error('原版存档已更新。请先导出工具存档，再选择重新读取原版。');
    }
    const json = JSON.stringify(regularSave());
    localStorage.setItem(BACKUP_KEY, JSON.stringify({ value: current, at: Date.now() }));
    localStorage.setItem(SAVE_KEY, json);
    baseline = json;
    draft = { value: json, baseline: json };
    localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    status('已写回原版存档。回到原版时会刷新页面。');
  }

  function download(value, name) {
    const url = URL.createObjectURL(new Blob([value], { type: 'application/json;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }

  function stop() {
    running = false;
    clearTimeout(timer);
    bridge?.setAutoConfirmLevel(false);
    byId('run').textContent = '开始挂机';
  }

  async function tick() {
    if (!running) return;
    try {
      if (!operation) {
        bridge.confirmLevel();
        if (byId('autoClaim').checked) {
          const claimed = bridge.claimAll();
          if (claimed.ok) counters.claimed += claimed.count;
        }
        if (byId('autoChest').checked) {
          const chests = bridge.openChests(50);
          if (chests.ok) counters.chests += chests.opened;
        }
        if (byId('autoOpen').checked) {
          const result = bridge.openOne();
          if (result.ok) counters.opened++;
          else if (!['page is busy', 'no openable pack'].includes(result.reason)) checkResult(result);
        }
        refresh();
        status('挂机中 · 已领 ' + counters.claimed + ' 次 · 开箱 ' + counters.chests + ' 个 · 开包 ' + counters.opened + ' 个' +
          '\n已确认升级弹窗 ' + bridge.levelConfirmations() + ' 次');
      }
      timer = setTimeout(tick, validInt(byId('interval'), 150, 60000));
    } catch (error) {
      stop();
      status(error.message);
    }
  }

  function loadOptions() {
    for (const field of ['drawWeights', 'chestWeights']) byId(field).value = weightConfig[field]?.join(',') ?? '';
    byId('nameInput').value = weightConfig.nameInput;
  }

  function disposeFrame() {
    stop();
    frame?.remove();
    frame = null;
    bridge = null;
    delete window[SESSION];
    refresh();
  }

  async function activate() {
    const initialSave = localStorage.getItem(SAVE_KEY);
    baseline = initialSave;
    if (draft && (typeof draft !== 'object' || typeof draft.value !== 'string')) draft = null;
    status('载入当前版本的游戏');
    const response = await fetch(location.origin + '/', { credentials: 'same-origin' });
    if (!response.ok) throw new Error('网页载入状态 ' + response.status);
    const page = new DOMParser().parseFromString(await response.text(), 'text/html');
    const candidates = Array.from(page.scripts).filter(script =>
      !script.hasAttribute('src') && script.textContent.includes("const STORE='human-archive-pixel-2';"));
    if (candidates.length !== 1) throw new Error('游戏脚本入口已更新，请更新挂机工具');
    const target = candidates[0];
    const scriptSource = patchGameSource(target.textContent, BRIDGE_SOURCE);
    for (const node of page.querySelectorAll('script, noscript, meta[http-equiv="refresh" i]')) {
      if (node !== target) node.remove();
    }
    const base = page.createElement('base');
    base.href = location.href;
    page.head.prepend(base);
    const setup = page.createElement('script');
    setup.textContent = 'window.__archiveToolStorage=parent.' + SESSION + '.storage;' +
      'window.__archiveToolConfig=parent.' + SESSION + '.config;';
    target.before(setup);
    target.textContent = scriptSource;

    const nextFrame = document.createElement('iframe');
    nextFrame.title = '1000亿分之一 · 挂机模式';
    nextFrame.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0;background:#f6f3eb;z-index:2147483646';
    nextFrame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    const loaded = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('游戏初始化超时')), 15000);
      nextFrame.addEventListener('load', () => {
        clearTimeout(timeout);
        const api = nextFrame.contentWindow?.__archiveBridge;
        if (api) resolve(api);
        else reject(new Error('游戏桥接初始化失败。网页版本可能已经更新。'));
      }, { once: true });
    });
    window[SESSION] = { storage, config: weightConfig };
    nextFrame.srcdoc = '<!doctype html>\n' + page.documentElement.outerHTML;
    frame = nextFrame;
    document.documentElement.append(frame);
    try {
      bridge = await loaded;
      const select = byId('pack');
      select.replaceChildren();
      for (const option of bridge.packCatalog()) {
        select.add(new Option(option.name + ' · ' + option.cards + ' 张（' + option.key + '）', option.key));
      }
      select.value = packKey || 'base:1';
      syncPackInput();
      loadOptions();
      refresh();
      status(draft && draft.baseline !== initialSave
        ? '已恢复工具副本。原版另有更新，写回前可先导出副本。'
        : '工具已就绪，进度会自动保存到本地副本。');
    } catch (error) {
      disposeFrame();
      throw error;
    }
  }

  function syncPackInput() {
    packKey = byId('pack').value;
    byId('count').value = bridge.getSave().packs[packKey] || 0;
  }

  function updateWeights() {
    const drawWeights = parseWeights(byId('drawWeights').value);
    const chestWeights = parseWeights(byId('chestWeights').value);
    checkResult(bridge.configure({ drawWeights, chestWeights }));
    localStorage.setItem(OPTIONS_KEY, JSON.stringify(weightConfig));
    status('权重已应用。此前预抽的卡继续按原结果结算。');
  }

  const actions = {
    activate,
    close: () => { disposeFrame(); location.reload(); },
    run: () => {
      if (running) { stop(); status('挂机已停止'); return; }
      if (!autoOptions.some(id => byId(id).checked)) throw new Error('请勾选至少一种挂机操作');
      validInt(byId('interval'), 150, 60000);
      bridge.setAutoConfirmLevel(true);
      running = true;
      byId('run').textContent = '停止挂机';
      timer = setTimeout(tick, 0);
    },
    claim: () => {
      const result = checkResult(bridge.claimAll());
      status('本次领取 ' + result.count + ' 项');
    },
    chests: () => {
      const result = checkResult(bridge.openChests(500));
      status('本次开启 ' + result.opened + ' 个宝箱');
    },
    open: () => {
      const result = checkResult(bridge.openOne());
      status(result.pack + '\n' + result.cards.map(card => ['N','R','SR','SSR','UR'][card.tier] + ' ' + card.name).join('\n'));
    },
    setPack: () => {
      checkResult(bridge.setPack(byId('pack').value, validInt(byId('count'), 0, 1000000)));
      status('卡包数量已写入');
    },
    setChests: () => {
      checkResult(bridge.setChests(validInt(byId('chestCount'), 0, 1000000)));
      status('宝箱数量已写入');
    },
    setLevel: () => {
      checkResult(bridge.setLevel(validInt(byId('level'), 1, 1000000)));
      status('等级已写入');
    },
    ur: () => { byId('drawWeights').value = '0,0,0,0,1'; updateWeights(); },
    defaults: () => { byId('drawWeights').value = ''; byId('chestWeights').value = ''; updateWeights(); },
    weights: updateWeights,
    read: () => { byId('saveJson').value = JSON.stringify(regularSave(), null, 2); status('已读取当前存档'); },
    write: () => {
      const value = validateSave(JSON.parse(byId('saveJson').value));
      checkResult(bridge.replaceSave(value));
      byId('saveJson').value = JSON.stringify(regularSave(), null, 2);
      syncPackInput();
      status('存档已应用，界面显示游戏校验后的数据。');
    },
    export: () => download(JSON.stringify(regularSave(), null, 2), '100bcards-save.json'),
    import: () => byId('file').click(),
    sync: syncDraft,
    backup: () => {
      const value = parse(localStorage.getItem(BACKUP_KEY))?.value;
      if (!value) throw new Error('完成一次写回原网页后，这里可导出写回前的存档');
      download(value, '100bcards-before-sync.json');
    },
    reset: () => {
      stop();
      download(JSON.stringify(regularSave(), null, 2), '100bcards-before-reset.json');
      localStorage.removeItem(DRAFT_KEY);
      draft = null;
      disposeFrame();
      return activate();
    },
  };

  root.addEventListener('click', async event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.id === 'toggle') {
      setCollapsed(!byId('controls').hidden);
      return;
    }
    if (operation || !actions[button.id]) return;
    operation = true;
    button.disabled = true;
    try {
      await actions[button.id]();
      refresh();
    } catch (error) {
      status(error?.message || String(error));
    } finally {
      operation = false;
      button.disabled = false;
    }
  });
  byId('pack').addEventListener('change', syncPackInput);
  byId('nameInput').addEventListener('input', event => {
    weightConfig.nameInput = event.target.value.trim().slice(0, 20);
    localStorage.setItem(OPTIONS_KEY, JSON.stringify(weightConfig));
  });
  byId('file').addEventListener('change', async () => {
    const file = byId('file').files[0];
    if (!file) return;
    try {
      byId('saveJson').value = JSON.stringify(validateSave(JSON.parse(await file.text())), null, 2);
      status('文件已载入编辑框。点击「应用 JSON」写入工具副本。');
    } catch (error) {
      status(error.message);
    } finally {
      byId('file').value = '';
    }
  });

  document.documentElement.append(host);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', launchTool, { once: true });
} else {
  launchTool();
}
