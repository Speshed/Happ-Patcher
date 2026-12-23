'use strict';
/**
 * Core Xray / Happ JSON routing & DNS patcher (zero dependencies).
 */

const DEFAULT_RU_DOMAINS = [
  'domain:ru',
  'domain:su',
  'domain:xn--p1ai',
  'geosite:category-ru',
];

const DEFAULT_OPTIONS = {
  addGeoIpRu: true,
  addRuDomains: true,
  addRuDns: true,
  ruDnsServer: '77.88.8.8',
  routeRuDnsDirect: true,
  ensureSniffing: true,
  domainStrategy: 'keep', // 'keep' | 'AsIs' | 'IPIfNonMatch' | 'IPOnDemand'
  extraDirectDomains: [],
  extraDirectIps: [],
  indent: 4,
};

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function isValidIpv4(str) {
  if (typeof str !== 'string') return false;
  const m = str.trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  for (let i = 1; i <= 4; i++) {
    const n = Number(m[i]);
    if (n < 0 || n > 255) return false;
  }
  return true;
}

function isValidIpv4Cidr(str) {
  if (typeof str !== 'string') return false;
  const parts = str.trim().split('/');
  if (parts.length !== 2) return false;
  if (!isValidIpv4(parts[0])) return false;
  if (!/^\d{1,2}$/.test(parts[1])) return false;
  const prefix = Number(parts[1]);
  return prefix >= 0 && prefix <= 32;
}

function ipv4ToInt(ip) {
  const parts = ip.trim().split('.').map(Number);
  return (((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0);
}

function isIpv4CoveredByEntry(ip, entry) {
  if (typeof entry !== 'string') return false;
  const e = entry.trim();
  if (e === ip) return true;
  if (isValidIpv4Cidr(e)) {
    const parts = e.split('/');
    const baseIp = parts[0];
    const prefix = Number(parts[1]);
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return (ipv4ToInt(ip) & mask) === (ipv4ToInt(baseIp) & mask);
  }
  return false;
}

function hasExtraMatcher(rule) {
  const extraKeys = ['port', 'sourcePort', 'network', 'source', 'user', 'inboundTag', 'protocol', 'attrs'];
  for (let i = 0; i < extraKeys.length; i++) {
    const val = rule[extraKeys[i]];
    if (val !== undefined && val !== null && !(Array.isArray(val) && val.length === 0) && val !== '') {
      return true;
    }
  }
  return false;
}

function isPureDirectDomainRule(rule, directTag) {
  return (
    isPlainObject(rule) &&
    rule.outboundTag === directTag &&
    Array.isArray(rule.domain) &&
    (!Array.isArray(rule.ip) || rule.ip.length === 0) &&
    !hasExtraMatcher(rule)
  );
}

function isPureDirectIpRule(rule, directTag) {
  return (
    isPlainObject(rule) &&
    rule.outboundTag === directTag &&
    Array.isArray(rule.ip) &&
    (!Array.isArray(rule.domain) || rule.domain.length === 0) &&
    !hasExtraMatcher(rule)
  );
}

function findDirectTag(cfg) {
  if (Array.isArray(cfg.outbounds)) {
    const exact = cfg.outbounds.find(function (o) {
      return isPlainObject(o) && o.protocol === 'freedom' && o.tag === 'direct';
    });
    if (exact) return exact.tag;
    const anyFreedom = cfg.outbounds.find(function (o) {
      return isPlainObject(o) && o.protocol === 'freedom' && typeof o.tag === 'string' && o.tag.trim();
    });
    if (anyFreedom) return anyFreedom.tag;
  }
  return 'direct';
}

function findIpCoveringRule(ip, rules, directTag) {
  const isV4 = isValidIpv4(ip);
  const ipNorm = ip.trim();
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (!isPureDirectIpRule(rule, directTag)) continue;
    for (let j = 0; j < rule.ip.length; j++) {
      const entry = String(rule.ip[j] || '').trim();
      if (entry === ipNorm || entry === ipNorm + '/32') {
        return { rule: rule, entry: entry, index: i };
      }
      if (isV4 && isIpv4CoveredByEntry(ipNorm, entry)) {
        return { rule: rule, entry: entry, index: i };
      }
    }
  }
  return null;
}

function normalizeUserEntry(raw) {
  const s = String(raw || '').trim();
  if (!s || s.startsWith('#') || s.startsWith('//')) return null;

  // Explicit Xray prefixes
  if (/^(domain|full|keyword|regexp|geosite):/i.test(s)) {
    const idx = s.indexOf(':');
    const prefix = s.slice(0, idx).toLowerCase();
    const rest = s.slice(idx + 1).trim();
    if (!rest) return null;
    return { kind: 'domain', value: prefix + ':' + rest };
  }
  if (/^geoip:/i.test(s)) {
    const rest = s.slice(6).trim().toLowerCase();
    if (!rest) return null;
    return { kind: 'ip', value: 'geoip:' + rest };
  }
  if (isValidIpv4(s)) {
    return { kind: 'ip', value: s + '/32' };
  }
  if (isValidIpv4Cidr(s)) {
    return { kind: 'ip', value: s };
  }

  // Strip URL scheme, path, query, hash, and port
  let host = s.replace(/^https?:\/\//i, '');
  host = host.replace(/[/?#].*$/, '');
  host = host.replace(/:\d+$/, '');
  host = host.replace(/\.+$/, '').trim().toLowerCase();

  if (isValidIpv4(host)) {
    return { kind: 'ip', value: host + '/32' };
  }
  if (!host || /\s/.test(host) || host.indexOf('..') !== -1 || !/^[a-z0-9.-]+$/i.test(host)) {
    return { kind: 'invalid', value: s };
  }
  return { kind: 'domain', value: 'domain:' + host };
}

function findSafeInsertIndex(rules, directTag) {
  // Insert right after leading diagnostics, DNS-proxy, and block rules so
  // custom direct rules override later proxy catch-all rules without
  // breaking adblock or explicit DNS-over-proxy rules.
  let idx = 0;
  for (let i = 0; i < rules.length && i < 6; i++) {
    const r = rules[i];
    if (!isPlainObject(r)) break;
    const isBlock = r.outboundTag === 'block';
    const isDiag = typeof r.ruleTag === 'string' && r.ruleTag.toLowerCase().indexOf('diag') !== -1;
    const isDnsProxy =
      r.outboundTag !== directTag &&
      Array.isArray(r.domain) &&
      r.domain.length > 0 &&
      r.domain.every(function (d) {
        return String(d || '').toLowerCase().indexOf('full:') === 0;
      }) &&
      r.domain.some(function (d) {
        const s = String(d || '').toLowerCase();
        return s.indexOf('dns.google') !== -1 || s.indexOf('cloudflare-dns.com') !== -1;
      });
    const isBtDirect =
      r.outboundTag === directTag &&
      Array.isArray(r.protocol) &&
      r.protocol.indexOf('bittorrent') !== -1;
    if (isBlock || isDiag || isDnsProxy || isBtDirect) {
      idx = i + 1;
    } else {
      break;
    }
  }
  return idx;
}

function findRuDirectDomainSet(rules, directTag) {
  const seen = new Set();
  for (let i = 0; i < rules.length; i++) {
    const r = rules[i];
    if (!isPureDirectDomainRule(r, directTag)) continue;
    for (let j = 0; j < r.domain.length; j++) {
      seen.add(String(r.domain[j] || '').trim().toLowerCase());
    }
  }
  return seen;
}

function isXrayConfigObject(obj) {
  if (!isPlainObject(obj)) return false;
  return Boolean(obj.outbounds || obj.routing || obj.dns || obj.inbounds);
}

function cloneJson(val) {
  return JSON.parse(JSON.stringify(val));
}

function patchSingleConfig(inputCfg, userOptions) {
  const opts = Object.assign({}, DEFAULT_OPTIONS, userOptions || {});
  const cfg = cloneJson(inputCfg);
  const logs = [];
  let changed = false;

  const remark = typeof cfg.remarks === 'string' && cfg.remarks.trim() ? cfg.remarks.trim() : 'без названия';
  if (!isXrayConfigObject(cfg)) {
    logs.push({ level: 'skip', text: 'Пропущен объект (не похож на конфиг Xray/Happ).' });
    return { config: cfg, changed: false, logs: logs, remark: remark };
  }

  const directTag = findDirectTag(cfg);
  if (!isPlainObject(cfg.routing)) {
    cfg.routing = { domainStrategy: 'AsIs', rules: [] };
    changed = true;
    logs.push({ level: 'add', text: 'Создана отсутствовавшая секция routing.' });
  }
  if (!Array.isArray(cfg.routing.rules)) {
    cfg.routing.rules = [];
    changed = true;
  }

  const rules = cfg.routing.rules;

  // 1. Optional domainStrategy override
  const allowedStrategies = ['AsIs', 'IPIfNonMatch', 'IPOnDemand'];
  if (opts.domainStrategy && opts.domainStrategy !== 'keep' && allowedStrategies.indexOf(opts.domainStrategy) !== -1) {
    const prev = cfg.routing.domainStrategy || 'не задано';
    if (cfg.routing.domainStrategy !== opts.domainStrategy) {
      cfg.routing.domainStrategy = opts.domainStrategy;
      changed = true;
      logs.push({ level: 'add', text: 'routing.domainStrategy: ' + prev + ' -> ' + opts.domainStrategy });
    } else {
      logs.push({ level: 'ok', text: 'routing.domainStrategy уже стоит: ' + opts.domainStrategy });
    }
  }

  // 2. Ensure sniffing on socks/http inbounds
  if (opts.ensureSniffing && Array.isArray(cfg.inbounds)) {
    let sniffUpdated = 0;
    for (let i = 0; i < cfg.inbounds.length; i++) {
      const ib = cfg.inbounds[i];
      if (!isPlainObject(ib)) continue;
      if (ib.protocol !== 'socks' && ib.protocol !== 'http') continue;
      if (!isPlainObject(ib.sniffing) || ib.sniffing.enabled !== true) {
        ib.sniffing = {
          enabled: true,
          destOverride: ['http', 'tls', 'quic'],
          routeOnly: true,
        };
        sniffUpdated++;
        changed = true;
      }
    }
    if (sniffUpdated > 0) {
      logs.push({ level: 'add', text: 'Включён sniffing на ' + sniffUpdated + ' inbound(s).' });
    } else {
      logs.push({ level: 'ok', text: 'sniffing во inbounds уже включён.' });
    }
  }

  // 3. Parse extra user entries (domains & IPs/CIDRs)
  const extraDomains = [];
  const extraIps = [];
  const invalidEntries = [];
  const rawExtras = []
    .concat(Array.isArray(opts.extraDirectDomains) ? opts.extraDirectDomains : [])
    .concat(Array.isArray(opts.extraDirectIps) ? opts.extraDirectIps : []);

  const seenExtras = new Set();
  for (let i = 0; i < rawExtras.length; i++) {
    const parsed = normalizeUserEntry(rawExtras[i]);
    if (!parsed) continue;
    if (parsed.kind === 'invalid') {
      invalidEntries.push(parsed.value);
      continue;
    }
    const key = parsed.kind + ':' + parsed.value.toLowerCase();
    if (seenExtras.has(key)) continue;
    seenExtras.add(key);
    if (parsed.kind === 'domain') extraDomains.push(parsed.value);
    if (parsed.kind === 'ip') extraIps.push(parsed.value);
  }
  if (invalidEntries.length > 0) {
    logs.push({ level: 'warn', text: 'Пропущены некорректные записи: ' + invalidEntries.join(', ') });
  }

  // 4. Add missing base RU domain rules (domain:ru, domain:su, domain:xn--p1ai, geosite:category-ru)
  const existingDirectDomains = findRuDirectDomainSet(rules, directTag);
  if (opts.addRuDomains) {
    const missingRu = DEFAULT_RU_DOMAINS.filter(function (d) {
      return !existingDirectDomains.has(d.toLowerCase());
    });
    if (missingRu.length > 0) {
      const insertAt = findSafeInsertIndex(rules, directTag);
      rules.splice(insertAt, 0, {
        type: 'field',
        domain: missingRu,
        outboundTag: directTag,
        ruleTag: 'ru-domains-direct',
      });
      missingRu.forEach(function (d) { existingDirectDomains.add(d.toLowerCase()); });
      changed = true;
      logs.push({ level: 'add', text: 'Добавлены RU-домены в ' + directTag + ': ' + missingRu.join(', ') });
    } else {
      logs.push({ level: 'ok', text: 'Базовые RU-зоны (ru, su, xn--p1ai, category-ru) уже есть в ' + directTag + '.' });
    }
  }

  // 5. Add extra user direct domains (insert near top after block/diag/dns-proxy)
  if (extraDomains.length > 0) {
    const existingCustomRule = rules.find(function (r) {
      return isPureDirectDomainRule(r, directTag) && r.ruleTag === 'custom-ru-direct';
    });
    const toAdd = extraDomains.filter(function (d) {
      return !existingDirectDomains.has(d.toLowerCase());
    });
    if (toAdd.length > 0) {
      if (existingCustomRule) {
        for (let i = 0; i < toAdd.length; i++) {
          existingCustomRule.domain.push(toAdd[i]);
        }
      } else {
        const insertAt = findSafeInsertIndex(rules, directTag);
        rules.splice(insertAt, 0, {
          type: 'field',
          domain: toAdd,
          outboundTag: directTag,
          ruleTag: 'custom-ru-direct',
        });
      }
      changed = true;
      logs.push({ level: 'add', text: 'Добавлены свои домены в ' + directTag + ': ' + toAdd.join(', ') });
    } else {
      logs.push({ level: 'ok', text: 'Все указанные свои домены уже есть в ' + directTag + '.' });
    }
  }

  // 6. Add geoip:ru (and any extra user IPs) to direct IP rule
  const hasGeoIpRu = rules.some(function (r) {
    return isPureDirectIpRule(r, directTag) && r.ip.some(function (x) {
      return String(x || '').trim().toLowerCase() === 'geoip:ru';
    });
  });

  if (opts.addGeoIpRu) {
    if (!hasGeoIpRu) {
      const privateRule = rules.find(function (r) {
        return isPureDirectIpRule(r, directTag) && r.ip.some(function (x) {
          return String(x || '').trim().toLowerCase() === 'geoip:private';
        });
      });
      if (privateRule) {
        privateRule.ip.push('geoip:ru');
      } else {
        const insertAt = findSafeInsertIndex(rules, directTag);
        rules.splice(insertAt, 0, {
          type: 'field',
          ip: ['geoip:ru'],
          outboundTag: directTag,
          ruleTag: 'ru-geoip-direct',
        });
      }
      changed = true;
      logs.push({ level: 'add', text: 'Добавлено правило geoip:ru -> ' + directTag + '.' });
    } else {
      logs.push({ level: 'ok', text: 'geoip:ru уже есть в ' + directTag + '.' });
    }
  }

  if (extraIps.length > 0) {
    const newIps = [];
    for (let i = 0; i < extraIps.length; i++) {
      const ipEntry = extraIps[i];
      const probe = ipEntry.endsWith('/32') ? ipEntry.slice(0, -3) : ipEntry;
      if (probe.indexOf('/') === -1 && isValidIpv4(probe) && findIpCoveringRule(probe, rules, directTag)) {
        continue;
      }
      const exactExists = rules.some(function (r) {
        return isPureDirectIpRule(r, directTag) && r.ip.some(function (x) {
          return String(x || '').trim().toLowerCase() === ipEntry.toLowerCase();
        });
      });
      if (!exactExists) newIps.push(ipEntry);
    }
    if (newIps.length > 0) {
      const existingCustomIp = rules.find(function (r) {
        return isPureDirectIpRule(r, directTag) && r.ruleTag === 'custom-ip-direct';
      });
      if (existingCustomIp) {
        newIps.forEach(function (x) { existingCustomIp.ip.push(x); });
      } else {
        const insertAt = findSafeInsertIndex(rules, directTag);
        rules.splice(insertAt, 0, {
          type: 'field',
          ip: newIps,
          outboundTag: directTag,
          ruleTag: 'custom-ip-direct',
        });
      }
      changed = true;
      logs.push({ level: 'add', text: 'Добавлены свои IP/CIDR в ' + directTag + ': ' + newIps.join(', ') });
    } else {
      logs.push({ level: 'ok', text: 'Все указанные свои IP/CIDR уже покрываются direct-правилами.' });
    }
  }

  // 7. Add Russian DNS server for RU domains (+ direct route for that DNS IP if needed)
  if (opts.addRuDns) {
    const dnsIp = String(opts.ruDnsServer || '77.88.8.8').trim();
    if (!dnsIp) {
      logs.push({ level: 'warn', text: 'RU DNS не указан — шаг пропущен.' });
    } else {
      if (!isPlainObject(cfg.dns)) {
        cfg.dns = { servers: ['1.1.1.1', '8.8.8.8'] };
        changed = true;
      }
      if (!Array.isArray(cfg.dns.servers)) {
        cfg.dns.servers = [];
        changed = true;
      }

      const targetDnsDomains = DEFAULT_RU_DOMAINS.slice();
      for (let i = 0; i < extraDomains.length; i++) {
        const d = extraDomains[i];
        if (!/\.(ru|su|xn--p1ai)$/i.test(d) && targetDnsDomains.indexOf(d) === -1) {
          targetDnsDomains.push(d);
        }
      }

      let existingObjIdx = -1;
      for (let i = 0; i < cfg.dns.servers.length; i++) {
        const srv = cfg.dns.servers[i];
        if (isPlainObject(srv) && String(srv.address || '').trim() === dnsIp && Array.isArray(srv.domains)) {
          existingObjIdx = i;
          break;
        }
      }

      if (existingObjIdx >= 0) {
        const srvObj = cfg.dns.servers[existingObjIdx];
        const lowerSet = new Set(srvObj.domains.map(function (x) { return String(x || '').trim().toLowerCase(); }));
        const missing = targetDnsDomains.filter(function (x) { return !lowerSet.has(x.toLowerCase()); });
        if (missing.length > 0) {
          missing.forEach(function (x) { srvObj.domains.push(x); });
          changed = true;
          logs.push({ level: 'add', text: 'Обновлён DNS ' + dnsIp + ' (добавлены: ' + missing.join(', ') + ').' });
        } else {
          logs.push({ level: 'ok', text: 'RU DNS ' + dnsIp + ' для RU-доменов уже настроен.' });
        }
      } else {
        cfg.dns.servers.unshift({
          address: dnsIp,
          domains: targetDnsDomains,
        });
        changed = true;
        logs.push({ level: 'add', text: 'Добавлен RU DNS ' + dnsIp + ' в начало dns.servers (' + targetDnsDomains.join(', ') + ').' });
      }

      if (opts.routeRuDnsDirect && isValidIpv4(dnsIp)) {
        const covered = findIpCoveringRule(dnsIp, rules, directTag);
        if (covered) {
          logs.push({ level: 'ok', text: 'IP DNS ' + dnsIp + ' уже входит в direct (' + covered.entry + ').' });
        } else {
          const insertAt = findSafeInsertIndex(rules, directTag);
          rules.splice(insertAt, 0, {
            type: 'field',
            ip: [dnsIp + '/32'],
            outboundTag: directTag,
            ruleTag: 'ru-dns-direct',
          });
          changed = true;
          logs.push({ level: 'add', text: 'Добавлен маршрут ' + dnsIp + '/32 -> ' + directTag + ' для RU DNS.' });
        }
      }
    }
  }

  logs.push({ level: 'ok', text: 'Секция outbounds (ключи/сервер) не изменена.' });
  return { config: cfg, changed: changed, logs: logs, remark: remark };
}

function patchAnyHappJson(parsed, userOptions) {
  if (Array.isArray(parsed)) {
    const outArr = [];
    let anyChanged = false;
    const reports = [];
    for (let i = 0; i < parsed.length; i++) {
      const res = patchSingleConfig(parsed[i], userOptions);
      outArr.push(res.config);
      if (res.changed) anyChanged = true;
      reports.push(res);
    }
    return { data: outArr, changed: anyChanged, reports: reports, isArray: true };
  }
  const single = patchSingleConfig(parsed, userOptions);
  return { data: single.config, changed: single.changed, reports: [single], isArray: false };
}

module.exports = {
  DEFAULT_RU_DOMAINS,
  DEFAULT_OPTIONS,
  normalizeUserEntry,
  isIpv4CoveredByEntry,
  isXrayConfigObject,
  patchSingleConfig,
  patchAnyHappJson,
};
