'use strict';
/**
 * CLI tool to patch Happ / Xray JSON profiles locally so .ru sites work cleanly.
 *
 * Usage:
 *   node fix_happ_json.js <file.json | folder> [options]
 *
 * Options:
 *   --out <file>          Write patched JSON to a specific file (single file mode)
 *   --config <file>       Path to config.json (defaults to ./config.json if present)
 *   --extra <list>        Comma-separated extra direct domains/URLs/IPs (e.g. example.ru,portal.example.com)
 *   --dns <ip>            Russian DNS IP (default: 77.88.8.8)
 *   --strategy <mode>     keep | AsIs | IPIfNonMatch | IPOnDemand
 *   --no-geoip-ru         Do not add geoip:ru
 *   --no-ru-dns           Do not add Russian DNS server
 *   --no-ru-domains       Do not add base RU domain rules
 *   --no-backup           Do not create .bak backup when overwriting
 *   --dry-run             Only print planned changes without writing files
 */

const fs = require('fs');
const path = require('path');
const { DEFAULT_OPTIONS, isXrayConfigObject, patchAnyHappJson } = require('./lib/patch-core');

const ROOT_DIR = __dirname;
const SKIP_BASENAMES = new Set(['config.json', 'package.json', 'package-lock.json', 'tsconfig.json']);

function parseArgs(argv) {
  const res = {
    target: '',
    outFile: '',
    configPath: path.join(ROOT_DIR, 'config.json'),
    extra: [],
    dns: null,
    strategy: null,
    addGeoIpRu: null,
    addRuDns: null,
    addRuDomains: null,
    createBackup: null,
    dryRun: false,
    quiet: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out' && i + 1 < argv.length) {
      res.outFile = argv[++i];
    } else if (a === '--config' && i + 1 < argv.length) {
      res.configPath = path.resolve(argv[++i]);
    } else if (a === '--extra' && i + 1 < argv.length) {
      const parts = String(argv[++i]).split(/[,;\s]+/).filter(Boolean);
      res.extra.push(...parts);
    } else if (a === '--dns' && i + 1 < argv.length) {
      res.dns = argv[++i].trim();
    } else if (a === '--strategy' && i + 1 < argv.length) {
      res.strategy = argv[++i].trim();
    } else if (a === '--no-geoip-ru') {
      res.addGeoIpRu = false;
    } else if (a === '--no-ru-dns') {
      res.addRuDns = false;
    } else if (a === '--no-ru-domains') {
      res.addRuDomains = false;
    } else if (a === '--no-backup') {
      res.createBackup = false;
    } else if (a === '--dry-run') {
      res.dryRun = true;
    } else if (a === '--quiet') {
      res.quiet = true;
    } else if (!a.startsWith('--') && !res.target) {
      res.target = a.replace(/^["']|["']$/g, '').trim();
    }
  }
  return res;
}

function loadConfig(configPath) {
  const base = Object.assign({}, DEFAULT_OPTIONS, { createBackup: true });
  if (fs.existsSync(configPath)) {
    try {
      const raw = fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw);
      return Object.assign(base, parsed);
    } catch (err) {
      console.warn('[WARN] Не удалось прочитать config.json (' + err.message + '), использую настройки по умолчанию.');
    }
  }
  return base;
}

function collectJsonFiles(targetPath) {
  const st = fs.statSync(targetPath);
  if (st.isFile()) return [targetPath];

  const files = [];
  function walk(dir, depth) {
    if (depth > 4) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === '.git' || ent.name === 'node_modules') continue;
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        const low = ent.name.toLowerCase();
        if (!low.endsWith('.json')) continue;
        if (SKIP_BASENAMES.has(low)) continue;
        if (low.endsWith('.fixed.json') || low.endsWith('.bak.json')) continue;
        files.push(full);
      }
    }
  }
  walk(targetPath, 0);
  return files;
}

function printReport(filePath, result, quiet) {
  if (quiet) return;
  console.log('\n--- ' + filePath + ' ---');
  for (let i = 0; i < result.reports.length; i++) {
    const rep = result.reports[i];
    if (result.isArray) {
      console.log('[' + (i + 1) + '] Профиль: ' + rep.remark);
    } else {
      console.log('Профиль: ' + rep.remark);
    }
    for (let j = 0; j < rep.logs.length; j++) {
      const item = rep.logs[j];
      const prefix =
        item.level === 'add' ? '  [+]' :
        item.level === 'warn' ? '  [!]' :
        item.level === 'skip' ? '  [-]' : '  [=]';
      console.log(prefix + ' ' + item.text);
    }
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.target) {
    console.error('[ERROR] Укажите путь к .json-файлу или папке с профилями.');
    console.error('Пример: node fix_happ_json.js profile.json');
    process.exit(1);
  }

  const absTarget = path.resolve(args.target);
  if (!fs.existsSync(absTarget)) {
    console.error('[ERROR] Путь не найден: ' + absTarget);
    process.exit(1);
  }

  const opts = loadConfig(args.configPath);
  if (args.extra.length > 0) {
    opts.extraDirectDomains = (Array.isArray(opts.extraDirectDomains) ? opts.extraDirectDomains : []).concat(args.extra);
  }
  if (args.dns !== null) opts.ruDnsServer = args.dns;
  if (args.strategy !== null) opts.domainStrategy = args.strategy;
  if (args.addGeoIpRu !== null) opts.addGeoIpRu = args.addGeoIpRu;
  if (args.addRuDns !== null) opts.addRuDns = args.addRuDns;
  if (args.addRuDomains !== null) opts.addRuDomains = args.addRuDomains;
  if (args.createBackup !== null) opts.createBackup = args.createBackup;

  const indent = Number.isInteger(opts.indent) && opts.indent >= 0 && opts.indent <= 8 ? opts.indent : 4;
  const files = collectJsonFiles(absTarget);
  if (files.length === 0) {
    console.log('[INFO] Подходящих .json-файлов не найдено.');
    process.exit(0);
  }

  if (args.outFile && files.length !== 1) {
    console.error('[ERROR] Параметр --out можно использовать только для одного файла.');
    process.exit(1);
  }

  let patchedCount = 0;
  let unchangedCount = 0;
  let skippedCount = 0;
  let errorCount = 0;

  for (const filePath of files) {
    let parsed;
    try {
      const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
      parsed = JSON.parse(raw);
    } catch (err) {
      errorCount++;
      console.error('[ERROR] Ошибка чтения/парсинга JSON в ' + filePath + ': ' + err.message);
      continue;
    }

    const looksValid = Array.isArray(parsed)
      ? parsed.some(isXrayConfigObject)
      : isXrayConfigObject(parsed);

    if (!looksValid) {
      skippedCount++;
      if (!args.quiet) console.log('[SKIP] Не является конфигом Xray/Happ: ' + filePath);
      continue;
    }

    const result = patchAnyHappJson(parsed, opts);
    printReport(filePath, result, args.quiet);

    const outputText = JSON.stringify(result.data, null, indent) + '\n';

    if (args.dryRun) {
      if (result.changed) patchedCount++;
      else unchangedCount++;
      continue;
    }

    if (args.outFile) {
      const absOut = path.resolve(args.outFile);
      fs.writeFileSync(absOut, outputText, 'utf8');
      if (result.changed) patchedCount++;
      else unchangedCount++;
      if (!args.quiet) console.log('  [SAVED] ' + absOut);
      continue;
    }

    if (!result.changed) {
      unchangedCount++;
      if (!args.quiet) console.log('  [OK] Изменения не требуются, файл оставлен как есть.');
      continue;
    }

    if (opts.createBackup !== false) {
      const bakPath = filePath + '.bak';
      if (!fs.existsSync(bakPath)) {
        fs.copyFileSync(filePath, bakPath);
      } else {
        fs.copyFileSync(filePath, filePath + '.' + Date.now() + '.bak');
      }
    }

    fs.writeFileSync(filePath, outputText, 'utf8');
    patchedCount++;
    if (!args.quiet) console.log('  [OK] Файл успешно обновлён.');
  }

  if (!args.quiet) {
    console.log('\n============================================================');
    console.log(
      'Итого: обновлено ' + patchedCount +
      ', уже в порядке ' + unchangedCount +
      ', пропущено ' + skippedCount +
      ', ошибок ' + errorCount
    );
    console.log('============================================================');
  }

  if (errorCount > 0) process.exit(2);
}

main();
