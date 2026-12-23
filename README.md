# Happ-JSON-Patcher

Локальная утилита для автоматической правки JSON-профилей **Happ / Xray**, чтобы российские сайты стабильно открывались напрямую (`direct`), в том числе в режиме **TUN**.

Инструмент работает **полностью офлайн** на вашем ПК — ваши ключи `VLESS/Reality`, `id`, `publicKey`, `shortId` и секция `outbounds` никуда не отправляются и не изменяются.

## Что именно правит программа

1. Добавляет **`geoip:ru`** в `direct`-правило `routing.rules` (в существующее правило с `geoip:private` либо отдельным блоком).
2. Проверяет и при необходимости добавляет базовые зоны РФ: `domain:ru`, `domain:su`, `domain:xn--p1ai`, `geosite:category-ru`.
3. Добавляет российский DNS (**`77.88.8.8`**, Yandex DNS — можно сменить в настройках) в начало `dns.servers` только для RU-доменов, сохраняя основной fallback (`1.1.1.1`, `8.8.8.8`).
4. Проверяет по CIDR, покрывается ли IP этого DNS `direct`-правилами (чтобы не создавать дублей); если нет — добавляет `<DNS_IP>/32 -> direct`.
5. Проверяет, что `sniffing` включён во `inbounds` (`socks`/`http`).
6. По желанию: добавляет ваши домены, URL или IP/CIDR в `direct` и переключает `routing.domainStrategy` (например, на `IPIfNonMatch` для TUN).

Повторный запуск безопасен: дубликаты не создаются, а при перезаписи файла автоматически сохраняется резервная копия `.bak`.

## Требования

- Для браузерного интерфейса (`3_open_ui.bat` / `happ_json_patcher.html`) ничего устанавливать не нужно.
- Для CLI и работы с буфером обмена (`1_patch_file_or_folder.bat`, `2_patch_clipboard.bat`): **Windows 10/11** и **Node.js 18+** (`npm install` не требуется).

## Три способа запуска

| Файл | Как использовать |
| :--- | :--- |
| **`3_open_ui.bat`** (или `happ_json_patcher.html`) | Визуальный интерфейс в браузере (без Node.js): вставьте JSON из Happ или перетащите `.json`-файл, выберите опции, нажмите «Починить JSON» и скопируйте или скачайте результат. |
| **`2_patch_clipboard.bat`** | Быстрая правка через буфер обмена: в Happ скопируйте JSON профиля (`Ctrl+A`, `Ctrl+C`), запустите батник, затем вставьте обратно (`Ctrl+V`). Корректно сохраняет кириллицу и эмодзи. |
| **`1_patch_file_or_folder.bat`** | Перетащите один `.json`-файл или папку с профилями на этот батник (поддерживаются одиночные профили и JSON-массивы). |

## Настройки по умолчанию (`config.json`)

- `addGeoIpRu` — добавлять ли `geoip:ru` (`true`)
- `addRuDomains` — добавлять ли `domain:ru`, `domain:su`, `domain:xn--p1ai`, `geosite:category-ru` (`true`)
- `addRuDns` / `ruDnsServer` — добавлять ли российский DNS и какой (`"77.88.8.8"`)
- `routeRuDnsDirect` — маршрутизировать ли IP DNS напрямую (`true`)
- `ensureSniffing` — включать ли `sniffing` в `socks`/`http` (`true`)
- `domainStrategy` — `"keep"`, `"IPIfNonMatch"`, `"AsIs"` или `"IPOnDemand"`
- `extraDirectDomains` — список своих доменов или ссылок (например, `["example.ru", "portal.example.com"]`)
- `extraDirectIps` — свои IP/CIDR в `direct`
- `createBackup` — создавать ли `.bak`-копию файла (`true`)

## Примеры из командной строки

```powershell
# Правка одного файла (создаст .bak и обновит файл)
node fix_happ_json.js profile.json

# Пакетная правка папки с доп. доменами и IPIfNonMatch
node fix_happ_json.js "C:\path\to\profiles" --extra example.ru,portal.example.com --strategy IPIfNonMatch

# Только предпросмотр изменений без записи на диск
node fix_happ_json.js profile.json --dry-run
```

## Безопасность

Не добавляйте ваши рабочие `.json`-профили и `.bak`-файлы в публичные репозитории (внутри них содержатся ваши личные VPN-ключи). В `.gitignore` соответствующие шаблоны уже исключены.

## Лицензия

MIT (см. файл `LICENSE`).
