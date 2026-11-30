// translation-source: c4f08253e6ac7d7949f55c8c6fec5e6a5335af6c3d0b6c3a2249f61f4963e91b
const ukNoun = (n, a, b, c) => n % 10 === 1 && n % 100 !== 11 ? a
  : n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14) ? b : c;
const ukAria = (x) => (l, d) => `${l} — часова шкала ${x}. ${d}. Клавіші зі стрілками озвучують окремі зразки.`;
const ukMb = (a, p = "на регістрі") => (r) => `${a}${r ? ` ${p} ${r}` : ""}.`;
const uk5m = (x) => (d) => `${x} · ${d} у 5-хвилинних інтервалах`;
const ukNo = (x) => `У записаному періоді ${x} не спостерігалося.`;
I18N.uk = localeValues([
  /* sys.nodata */ "Немає даних",
  /* sys.unreachable */ "Недоступно",
  /* sys.mb_only */ "X10A не в мережі — покази з Modbus",
  /* mode.stop */ "Зупинка",
  /* mode.heat */ "Опалення",
  /* mode.cool */ "Охолодження",
  /* mode.space */ "Опалення/охолодження приміщення",
  /* mode.dhw */ "Гаряча вода",
  /* mode.heat_dhw */ "Опалення + гаряча вода",
  /* mode.cool_dhw */ "Охолодження + гаряча вода",
  /* mode.space_dhw */ "Опалення/охолодження приміщення + гаряча вода",
  /* sys.unreachable_sub */ "Не вдається зв’язатися з пристроєм — повторна спроба…",
  /* sys.waiting */ "Очікування теплового насоса…",
  /* sys.operating */ "Працює",
  /* sys.standby */ "Очікування — не працює",
  /* sys.defrosting */ "Розморожування",
  /* sys.circulating */ "Циркуляція — компресор вимкнено",
  /* sys.cool_mode */ "Режим охолодження",
  /* sys.residual_circulating */ "Циркуляція залишкового тепла — без охолодження",
  /* sys.bsh_active */ "Електричний нагрівач бака активний",
  /* sys.disinfecting */ "Дезінфекція бака активна",
  /* sys.online */ "У мережі",
  /* sys.fault */ "Несправність",
  /* sys.warning */ "Попередження",
  /* sys.fault_line */ (c) => "Несправність · " + c + " — перевірте код несправності Daikin.",
  /* sys.warning_line */ (c) => "Попередження · " + c + " — перевірте тепловий насос.",
  /* sys.polled */ (s) => `Опитано ${s} с тому`,
  /* config.unreadable_title */ "Налаштування служб не читаються",
  /* config.unreadable_meta */ "Ця версія не змогла прочитати збережені налаштування служб. Вона використовує резервні налаштування й не замінила збережену копію. Новіша сумісна прошивка, можливо, зможе її відновити. Успішне збереження налаштувань служб замінює її; збереження лише контактів X10A чи протоколу — ні.",
  /* recovery.title */ "Режим відновлення",
  /* recovery.meta_heap */ "Пристрою кілька разів забракло пам’яті, тому він перезапускався. Тепер з’єднання з тепловим насосом і MQTT вимкнені, щоб вебінтерфейс залишався доступним. Найімовірніше, конфігурація правильна — встановіть новішу версію прошивки в розділі «Налаштування». Вимкнення й повторне ввімкнення живлення знову запускає повний набір служб.",
  /* recovery.meta */ "Пристрій кілька разів перезапускався й перейшов у режим відновлення. Обмін даними з тепловим насосом і MQTT призупинено. Перевірте конфігурацію — особливо контакти RX/TX на картці «Протокол» у налаштуваннях — і перезапустіть пристрій.",
  /* rollback.title */ "Зміна WiFi не вдалася — виконано відкат",
  /* rollback.meta */ (back) => `Пристрою не вдалося підключитися з новими налаштуваннями WiFi. Він відновив попередню мережу${back} і перезапустився. Перевірте назву мережі та пароль у «Налаштування → З’єднання», а потім повторіть спробу.`,
  /* crash.title_fault */ "Пристрій перезапустився після помилки",
  /* crash.title_orphan */ "Звіт про збій очікує з попереднього перезапуску",
  /* crash.reset */ "Скидання",
  /* crash.task */ "задача",
  /* crash.fw */ "ПЗ",
  /* crash.elf */ "elf",
  /* crash.corrupted */ "пошкоджено",
  /* crash.stored_dump */ "Збережений звіт про збій",
  /* crash.stored_hint */ "Вік звіту та його зв’язок із цим перезапуском невідомі.",
  /* crash.backtrace */ "Стек викликів",
  /* crash.download */ "Завантажити звіт про збій",
  /* crash.copy */ "Копіювати діагностику",
  /* crash.dismiss */ "Видалити звіт",
  /* crash.copied */ "Діагностику скопійовано — вставте її у звіт про помилку",
  /* crash.copy_fail */ "Не вдалося скопіювати — відкрийте /coredump і /diag вручну",
  /* crash.ask_dump */ "Видалити з пристрою? Дамп пам’яті теж буде видалено — спочатку завантажте його для звіту про помилку.",
  /* crash.ask */ "Видалити цей звіт із пристрою?",
  /* crash.ask_yes */ "Видалити",
  /* crash.ask_no */ "Залишити",
  /* crash.deleted */ "Звіт про збій видалено",
  /* crash.delete_fail */ "Пристрою не вдалося його видалити — звіт усе ще збережено",
  /* bug.row */ "Повідомити про помилку",
  /* bug.title */ "Повідомити про помилку",
  /* bug.intro */ "Коротко опишіть проблему. Пристрій додасть свій стан, покази та журнал, попередньо вилучивши назви мереж, адреси й назви серверів.",
  /* bug.what */ "Що відбувається",
  /* bug.need_text */ "Спочатку опишіть, що відбувається — одного-двох речень достатньо.",
  /* bug.continue */ "Підготувати звіт",
  /* bug.step2_title */ "Перевірте звіт",
  /* bug.step2 */ "Перегляньте звіт нижче. Кнопка скопіює його й відкриє форму проблеми GitHub із уже заповненим описом. Вставте звіт у поле «Device report», дайте відповіді на решту запитань і надішліть повідомлення.",
  /* bug.collecting */ "Збирання даних пристрою…",
  /* bug.collect_fail */ "Не вдалося прочитати дані пристрою — у звіті нижче зазначено, яких частин бракує.",
  /* bug.copy */ "Копіювати й відкрити GitHub",
  /* bug.download */ "Завантажити .md",
  /* bug.md_hint */ "Якщо копіювання не працює або вам зручніше скористатися файлом, завантажте той самий звіт у форматі .md. Перетягніть файл у поле «Device report» форми замість вставляння тексту.",
  /* bug.copied */ "Звіт скопійовано — вставте його в поле «Device report»",
  /* bug.copy_fail */ "Не вдалося скопіювати — виділіть текст нижче й скопіюйте його вручну",
  /* bug.redacted */ "Назву вашої мережі, адреси, брокер і назви серверів уже вилучено.",
  /* nav.settings */ "Налаштування",
  /* nav.back */ "Назад",
  /* nav.cards */ "Картки панелі",
  /* nav.diagnosis */ "Діагностика",
  /* nav.outdoor */ "Зовнішній блок",
  /* nav.settings_alert */ (n) => `Налаштування — ${n === 1 ? "не працює" : "не працюють"} ${n} ${ukNoun(n, "з’єднання", "з’єднання", "з’єднань")}`,
  /* src.modbus_tag */ "modbus",
  /* src.agree */ "Обидва джерела узгоджуються",
  /* src.delta */ (d, u) => `Різниця ${d}${u ? " " + u : ""}`,
  /* src.disagree */ "Два джерела по-різному визначають цей стан",
  /* conn.homehub */ "HomeHub",
  /* group.Modbus */ "Modbus",
  /* conn.title */ "З’єднання",
  /* conn.offline */ "Не в мережі",
  /* conn.disabled */ "Вимкнено",
  /* conn.connecting */ "Підключення…",
  /* conn.connected */ "Підключено",
  /* conn.resolving */ "Визначення адреси…",
  /* conn.eth_no_cable */ "Кабель не підключено",
  /* conn.eth_no_lease */ "Кабель підключено, адреси немає",
  /* conn.eth_fd */ "повний дуплекс",
  /* conn.enabled */ "Увімкнено",
  /* conn.enabled_noping */ "Увімкнено, вузол не відповідає на ping",
  /* conn.synced */ "Синхронізовано",
  /* conn.syncing */ "Синхронізація…",
  /* conn.error */ (e) => "Помилка: " + e,
  /* conn.connected_to */ (s) => "Підключено до " + s,
  /* conn.aria */ (label, state) => `${label}: ${state}. Торкніться, щоб змінити.`,
  /* modbus.err.mdns_not_found */ "HomeHub не знайдено через mDNS.",
  /* modbus.err.no_address */ "Адресу HomeHub не налаштовано.",
  /* modbus.err.resolve_failed */ "Не вдалося визначити адресу HomeHub.",
  /* modbus.err.connect_timeout */ "Час очікування з’єднання минув — HomeHub недоступний.",
  /* modbus.err.connection_refused */ "HomeHub доступний, але порт Modbus TCP закритий.",
  /* modbus.err.network_unreachable */ "Немає мережевого маршруту до HomeHub.",
  /* modbus.err.host_unreachable */ "HomeHub недоступний у мережі.",
  /* modbus.err.connect_failed */ "Не вдалося підключитися до HomeHub.",
  /* modbus.err.request_failed */ ukMb("Не вдалося сформувати запит Modbus", "для регістра"),
  /* modbus.err.send_timeout */ ukMb("Час надсилання запиту Modbus минув"),
  /* modbus.err.send_failed */ ukMb("Не вдалося надіслати запит Modbus"),
  /* modbus.err.response_timeout */ ukMb("Час очікування відповіді HomeHub минув"),
  /* modbus.err.connection_closed */ ukMb("HomeHub закрив з’єднання"),
  /* modbus.err.receive_failed */ ukMb("Не вдалося прочитати відповідь HomeHub"),
  /* modbus.err.invalid_response */ ukMb("Некоректна відповідь Modbus"),
  /* modbus.err.internal_error */ "Внутрішня помилка циклу опитування Modbus.",
  /* modbus.err.exception */ (r, n, why) => `HomeHub відхилив регістр ${r || "?"} (виняток ${n}: ${why}).`,
  /* modbus.exc.1 */ "неприпустима функція",
  /* modbus.exc.2 */ "неприпустима адреса даних",
  /* modbus.exc.3 */ "неприпустиме значення даних",
  /* modbus.exc.4 */ "відмова пристрою",
  /* modbus.exc.5 */ "запит підтверджено",
  /* modbus.exc.6 */ "пристрій зайнятий",
  /* modbus.exc.8 */ "помилка парності пам’яті",
  /* modbus.exc.10 */ "шлях шлюзу недоступний",
  /* modbus.exc.11 */ "цільовий пристрій не відповів",
  /* modbus.exc.unknown */ "невідома причина",
  /* card.model */ "Модель",
  /* card.hplink */ "Зв’язок із тепловим насосом",
  /* card.online */ "У мережі",
  /* card.uptime */ "Час роботи",
  /* card.freeheap */ "Вільна пам’ять",
  /* card.maxalloc */ "Найбільший вільний блок",
  /* card.offline */ "Не в мережі",
  /* card.protocol */ "Протокол",
  /* card.rxpin */ "Контакт RX",
  /* card.txpin */ "Контакт TX",
  /* card.capacity */ "Потужність",
  /* card.hplink_help */ "Показує, чи отримує ESP32 зараз коректні відповіді від теплового насоса через X10A.",
  /* card.protocol_help */ "X10A-I та X10A-S — два підтримувані формати кадрів сервісного інтерфейсу. Прошивка визначає формат за коректними відповідями.",
  /* card.rxpin_help */ "GPIO, на якому ESP32 приймає дані X10A від теплового насоса. Коли зв’язок відсутній, вибір запускає нову спробу автоматичного визначення з обраною парою.",
  /* card.txpin_help */ "GPIO, на якому ESP32 надсилає запити X10A до теплового насоса. RX і TX мають бути різними та відповідати фізичному підключенню.",
  /* card.capacity_iu */ "Потужність (внутрішній блок)",
  /* card.candidates */ "Можливі моделі",
  /* card.oueeprom */ "Ідентифікатор зовнішнього блока",
  /* card.checkup */ "Діагностика системи · 24 год",
  /* service.title */ "Холодоагент (опал.)",
  /* service.state.waiting */ "ОЧІКУЄ",
  /* service.state.observing */ "ЗАПИСУЄ",
  /* service.state.limited */ "ЧАСТКОВО",
  /* service.state.interrupted */ "ПАУЗА",
  /* service.short.observing */ (d) => `ЗАПИС · ${d}`,
  /* service.short.limited */ (d) => `ЗАПИС · ${d} · Частк.`,
  /* service.reason.unsupported_profile */ "Ця модель не надає всіх потрібних показань.",
  /* service.reason.compressor_not_running */ "Компресор не працює.",
  /* service.reason.unsupported_or_unknown_mode */ "Звичайне опалення приміщень не підтверджено.",
  /* service.reason.dhw_path */ "Тепловий насос нагріває гарячу воду.",
  /* service.reason.defrost */ "Зовнішній блок розморожується.",
  /* service.reason.unit_fault */ "Тепловий насос повідомляє про несправність або попередження.",
  /* service.reason.special_controller_phase */ "Активна коротка фаза запуску або особливого регулювання.",
  /* service.reason.missing_fresh_signal */ "Бракує принаймні одного потрібного поточного показання.",
  /* service.reason.poll_gap */ "З’єднання X10A було перервано або навмисно призупинено.",
  /* service.window */ (d, n) => `${d} · ${n} вимірювань`,
  /* service.help.observing */ "Запис цього циклу опалення.",
  /* service.help.limited */ "Пасивний запис цього циклу опалення; додатковий контекст неповний.",
  /* service.help.interrupted */ "Перезапуститься в наступному придатному циклі опалення.",
  /* service.common */ "Один цикл опалення, окремо від перевірок 24 h. Без оцінки кількості холодоагенту чи нормальних діапазонів. Клапан: команда, не виміряне положення.",
  /* check.fault */ "Несправність блока",
  /* check.dhw_loss */ "Охолодження бака ГВП",
  /* check.cycling */ "Запуски компресора",
  /* check.defrost */ "Відтавання",
  /* check.pressure */ "Тиск води",
  /* check.flow */ "Мін. витрата",
  /* check.flow.lowest */ "Найнижча витрата під час опалення",
  /* check.flow.runup */ "Вимірювання враховуються після щонайменше десяти хвилин безперервного опалення приміщень.",
  /* check.flow.assessment */ "В інструкції з монтажу вказано мінімальну витрату для кожної моделі та режиму роботи. Занадто мала витрата може спричинити помилку 7H.",
  /* check.flow.explain */ "Витрата показує, скільки літрів води проходить через тепловий насос за хвилину.",
  /* check.flow.show */ "Показати мінімум на графіку",
  /* check.flow.readout */ (value) => `У цьому проміжку щонайменше раз було виміряно ${value}. Опалення приміщень на той момент тривало щонайменше десять хвилин.`,
  /* check.flow.locations_missing */ "Час попередніх вимірювань із цим значенням не зберігся.",
  /* check.flow.unavailable */ "Бракує вимірювань для визначення найнижчої витрати під час опалення.",
  /* check.flow.waiting */ "Очікування періоду опалення, що відповідає умовам вимірювання.",
  /* check.heater */ "Електронагрівачі",
  /* check.retries */ "Лічильники захисту",
  /* check.status.ok */ "НОРМА",
  /* check.status.info */ "ПРИМІТКА",
  /* check.status.warn */ "УВАГА",
  /* check.status.collecting */ "ПЕРЕВІРКА",
  /* check.status.observation */ "ВИМІР",
  /* check.status.experimental */ "ТЕСТОВО",
  /* check.status.unavailable */ "Н/Д",
  /* check.dhw.maximum */ "Найсильніше охолодження бака",
  /* check.dhw.waiting */ "Очікування придатного годинного вікна.",
  /* check.dhw.no_window */ "За останні 24 год немає завершеного годинного вікна.",
  /* check.dhw.locations_missing */ "У поточному графіку немає часового вікна для раніших вимірювань із цим значенням.",
  /* check.dhw.stale */ "Поточні покази охолодження бака відсутні або застарілі; позначені вікна є історичними.",
  /* check.dhw.shape_step */ "Стрибкоподібне падіння температури за цю годину — відповідає водорозбору або швидкому перемішуванню.",
  /* check.dhw.shape_steady */ "Плавне охолодження без різкого стрибка — відповідає втратам очікування, гравітаційній або активній циркуляції.",
  /* check.dhw.circ_on */ "Зовнішній циркуляційний насос працював протягом цієї години (≥ 5 хв), що узгоджується з тепловтратами циркуляції.",
  /* check.dhw.circ_off */ "Зовнішній циркуляційний насос був вимкнений щонайменше 2 години, тому втрати через зовнішню циркуляцію тут малоймовірні.",
  /* check.dhw.pump_off */ "Внутрішній насос не працював, тому відбір тепла через 3-ходовий клапан малоймовірний; сам датчик R5T причину не доводить.",
  /* check.dhw.pump_on */ "Внутрішній насос опалення працював, тож відбір тепла через 3-ходовий клапан можливий; сам датчик R5T причину не доводить.",
  /* check.dhw.circ_label */ "Зовнішній циркуляційний насос",
  /* check.dhw.summary_phases */ (n) => `${n} фаза(-и) сильного охолодження (≥ 0,8 °C/h) за 24 год.`,
  /* check.dhw.summary_circ_on */ (name, withPump, total) => `${name} працював у ${withPump} з ${total} сильних фаз.`,
  /* check.dhw.summary_circ_off */ (name) => `${name} залишався вимкненим (≥ 2 год) під час зафіксованих сильних фаз.`,
  /* check.detail.value_label */ "Значення:",
  /* check.detail.assessment_label */ "Оцінка:",
  /* check.detail.ok */ "Правило не спрацювало в читабельних даних.",
  /* check.detail.info */ "Спостережений орієнтир; межа пояснена нижче.",
  /* check.detail.warn */ "Помилка пристрою або спостережений тривалий низький тиск.",
  /* check.detail.fault.error */ "Блок зараз повідомляє про помилку. Точний код наведено на картці «Робота».",
  /* check.detail.fault.warning */ "Блок зараз повідомляє про попередження або застереження, а не про помилку. Точний код наведено на картці «Робота».",
  /* check.detail.fault.past */ "Зараз повідомлення немає; у цьому періоді його зафіксовано. Зникнення не доводить причину чи усунення проблеми.",
  /* check.detail.fault.past_unknown */ "Зафіксовано повідомлення; поточний стан несправності не зчитується.",
  /* check.detail.collecting */ (a, b) => `Читабельні сигнали: ${a} з потрібних ${b}.`,
  /* check.detail.collecting_unknown */ "Немає поточної оцінки.",
  /* check.detail.observation */ "Лише спостереження; без загальної межі OK/УВАГА.",
  /* check.detail.experimental */ "Експериментальні лічильники; сталість не виключає обмеження.",
  /* check.detail.unavailable */ "Немає придатного сигналу в цьому профілі.",
  /* check.starts */ (n) => `${n} ${ukNoun(n, "запуск", "запуски", "запусків")}`,
  /* check.cycling.runs */ (n) => `${n} ${ukNoun(n, "цикл", "цикли", "циклів")}`,
  /* check.cycling.mean */ (d) => `У середньому ${d}`,
  /* check.cycling.completed */ "Завершені цикли",
  /* check.cycling.unclear */ "Призначення неясне",
  /* check.cycling.unclear_hint */ "Під час циклу режим може змінитися або частина даних може бути відсутня.",
  /* check.cycling.short */ "Цикли опалення в середньому короткі.",
  /* check.cycling.normal */ "Цикли опалення в середньому тривають достатньо довго.",
  /* check.cycling.few */ "Поки замало циклів опалення.",
  /* check.cycling.waiting */ "Потрібно більше даних.",
  /* check.cycling.class_unavailable */ "Ця система надає замало відомостей про цикли опалення.",
  /* check.cycling.unavailable */ "Немає даних про компресор.",
  /* check.cycling.stale */ "Наразі бракує показань.",
  /* check.cycling.history_empty */ "Історії ще немає.",
  /* check.cycling.timed_starts */ (s) => `${s} із зафіксованим часом`,
  /* check.cycling.run_start */ "Запуск",
  /* check.cycling.run_stop */ "Зупинка",
  /* check.cycling.run_duration */ "Тривалість",
  /* check.cycling.run_ongoing */ "Працює",
  /* check.cycling.run_stop_unknown */ "Час зупинки невідомий",
  /* check.cycling.no_timed_runs */ "За цю годину не зафіксовано часу жодного запуску.",
  /* check.cycling.run_details_unavailable */ "За цю годину немає даних про час окремих циклів.",
  /* check.cycling.saved_starts */ (s) => `З них ${s} збережено в погодинних даних до перезапуску.`,
  /* check.cycling.short_runs */ (n) => `${n} < 5 хв`,
  /* check.cycling.col_stop */ "Чому зупинився",
  /* check.cycling.stop_low_flow */ "Подача вище цілі · мала витрата",
  /* check.cycling.stop_low_rps */ "Подача вище цілі · низькі оберти",
  /* check.cycling.stop_req_off */ "Запит компресора завершено",
  /* check.cycling.stop_tgt_drop */ "Цільову температуру знижено",
  /* check.cycling.stop_defrost */ "Пауза на розморожування",
  /* check.cycling.stop_defrost_done */ "Розморожування завершено",
  /* check.cycling.stop_dhw */ "Перехід на ГВП",
  /* check.cycling.stop_normal_dhw */ "Цикл ГВП завершено",
  /* check.cycling.stop_normal */ "Звичайна зупинка",
  /* check.cycling.out_cond */ (v) => ` (${v} зовні)`,
  /* check.cycling.find_low_flow */ (minFlow, typ) => `Короткі цикли, мала витрата: над ціллю за хв (${minFlow}${typ}).`,
  /* check.cycling.find_low_rps */ (flow, cond) => `Короткі цикли, малі об.${cond}: над ціллю рано (${flow}).`,
  /* check.cycling.find_control */ "Стоп керуванням: запит вимк. або нижча ціль.",
  /* check.cycling.find_defrost_dhw */ (cond) => `Розм. & ГВП${cond}: пауза на розморожування й ГВП.`,
  /* check.cycling.find_defrost */ (cond) => `Розморожування${cond}: пауза для розморожування.`,
  /* check.cycling.find_dhw */ "ГВП: пауза для ГВП.",
  /* check.cycling.find_steady */ (flow) => flow ? `Рівне опалення: мін. ${flow}.` : "Рівне опалення.",
  /* check.cycling.pause_tag */ (d) => ` після паузи ${d}`,
  /* check.cycling.cond_tag */ (lwt, tgt) => tgt ? `подача ${lwt}, ціль ${tgt}` : `подача ${lwt}`,
  /* check.cycling.from_tag */ (prev) => ` з ${prev}`,
  /* check.cycling.rwt_tag */ (rwt) => `зворотна ${rwt}`,
  /* check.cycling.typ_tag */ (typ) => `, зазвичай ${typ}`,
  /* check.cycling.s_cool */ (at, pause, lwt, tgt) => `Старт ${at}${pause}: подача ${lwt}, ціль ${tgt}, запит активний.`,
  /* check.cycling.s_req */ (at, pause, cond) => `Старт ${at}${pause}: запит активний${cond}.`,
  /* check.cycling.s_tgt */ (at, pause, prev, tgt, cond) => `Старт ${at}${pause}: ціль підвищено${prev} до ${tgt}${cond}.`,
  /* check.cycling.s_defrost_after */ (at, pause, cond) => `Відновлено ${at}${pause}, розморожування завершено${cond}.`,
  /* check.cycling.s_dhw_after */ (at, pause, cond) => `Відновлено ${at}${pause}, ГВП завершено${cond}.`,
  /* check.cycling.s_defrost */ (at, pause) => `Старт ${at}${pause} для розморожування.`,
  /* check.cycling.s_dhw */ (at, pause, cond) => `Старт ${at}${pause} для ГВП${cond}.`,
  /* check.cycling.s_gen */ (at, pause, cond) => `Старт ${at}${pause}${cond}.`,
  /* check.cycling.e_low_flow */ (to, lwt, tgt, rwt, flow, typ) => `Стоп ${to}: подача ${lwt} вище цілі ${tgt}${rwt} при ${flow}${typ}.`,
  /* check.cycling.e_low_rps */ (to, lwt, tgt, rwt, flow, rps) => `Стоп ${to}: подача ${lwt} вище цілі ${tgt}${rwt} при ${flow} і ${rps}.`,
  /* check.cycling.e_req */ (to, vals) => `Стоп ${to}: запит завершено${vals}.`,
  /* check.cycling.e_tgt */ (to, prev, tgt, vals) => `Стоп ${to}: ціль знижено${prev} до ${tgt}${vals}.`,
  /* check.cycling.e_defrost_run */ (to, vals) => `Розморожування завершено ${to}${vals}.`,
  /* check.cycling.e_defrost_pause */ (to, vals) => `Стоп ${to} для розморожування${vals}.`,
  /* check.cycling.e_dhw */ (to, vals) => `Стоп ${to}: перехід на ГВП${vals}.`,
  /* check.cycling.e_norm */ (to, vals) => `Кінець ${to}${vals}.`,
  /* check.cycling.e_ongoing */ "Працював при ост. зчитуванні.",
  /* check.cycling.cause_unavailable */ "Немає деталей",
  /* check.cycling.cause_older_unavailable */ "Для цих попередніх циклів немає збережених відомостей про запуск і зупинку.",
  /* check.heater_context.categories */ "прапорець аварійного режиму|стан помилки|розморожування/відновлення|контур гарячої води|прапорець Silent Mode|надворі ≤+2°C|надворі >+2°C|компресор повідомлено зупиненим|Silent Mode + опалення за м’якої погоди",
  /* check.heater_context.states */ "Джерело не підтверджене|Спостереження без дати|Неповні 24 год|Архів ще не перевірено|Збереження очікується|Архів недоступний: пошкоджені або непрочитані записи|Непевний час|Насичення: нижні межі|Не підтримується",
  /* check.heater_context.notice */ "Щонайменше 15 хвилин повідомленої роботи нагрівача із Silent Mode, опаленням і м’якою зовнішньою температурою: попередня примітка проєкту.",
  /* check.heater_insp.runtime */ "Повідомлений час ON (24 год)",
  /* check.heater_insp.zero */ "За останні 24 год не повідомлялося про час ON.",
  /* check.heater_insp.zero_cov */ (d) => `За ${d} спостереження протягом останніх 24 год не повідомлялося про час ON.`,
  /* check.heater_insp.active */ "Повідомлено про активність протягом останніх 24 год.",
  /* check.heater_insp.active_cov */ (d) => `Повідомлено про активність протягом ${d} спостереження за останні 24 год.`,
  /* check.heater_insp.active_ctx */ (list) => `Спостерігалося одночасно з: ${list}.`,
  /* check.heater_insp.active_unclassified */ "Повідомлено про активність протягом останніх 24 год без класифікованого контексту.",
  /* check.heater_insp.active_unclassified_cov */ (d) => `Повідомлено про активність протягом ${d} спостереження за останні 24 год без класифікованого контексту.`,
  /* check.heater_insp.archive_incomplete */ "24-годинний архів контексту є неповним.",
  /* check.heater_insp.stale */ "Поточні покази відсутні або застарілі.",
  /* check.heater_insp.limit */ "Тривалість прапорця не є електричною енергією і не встановлює причину чи необхідність; відсутні сигнали та стани між зразками залишаються невідомими.",
  /* check.heater_insp.waiting */ "Очікування 24-годинних спостережень нагрівача.",
  /* check.heater_insp.unavailable */ "24-годинна діагностика нагрівача недоступна для цього джерела.",
  /* check.limit_deficit.title */ "Спостережені прапорці обмежень і усталений дефіцит цілі",
  /* check.limit_deficit.columns */ "Показник / обмежувач|Активно / час|Перекриття з дефіцитом",
  /* check.limit_deficit.channels */ "Обмеження нагнітання|Обмеження струму інвертора|Обмеження високого тиску|Обмеження низького тиску|Обмеження радіатора|Інше обмеження|Silent Mode|Low noise|Обмеження потужності",
  /* check.limit_deficit.totals */ "Опалення|Усталено (≥900 с)|Усталений дефіцит (≤−2.0 K)|Найдовша серія дефіциту|Дефіцит з обмежувачем|Необмежений дефіцит|Невідомий стан обмежувача|Мінімальне відхилення|Час читабельних обмежень|Ступені потужності",
  /* check.limit_deficit.notices */ "Попередня примітка: ≥30 хв безперервного усталеного дефіциту.|Попередня примітка: ≥30 хв усталеного дефіциту з активним обмежувачем.",
  /* check.limit_deficit.rule */ "Попередні спостереження проєкту: прогалини ≤15 с; 900 с безперервного підтвердженого опалення до BUH за сталої головної цілі; поріг ≤−2.0 K; примітки 1 800 с.",
  /* check.limit_deficit.limits */ "Не доводить потужність, підбір чи причину. Відсутні або утримані кінці залишаються невідомими. Обмеження потужності охоплює лише заявлені ступені.",
  /* check.min */ (m) => `${m} хв`,
  /* check.hour.latest */ "Останній інтервал",
  /* check.hour.earlier */ (h) => `на ${h} год раніше`,
  /* check.hour.other */ "Інше / невідомо",
  /* check.hour.gap */ "Прогалина у вимірюванні",
  /* check.hour.coverage */ (observed, possible) => possible ? `Зафіксовано ${observed} з ${possible}` : `Зафіксовано ${observed} · минулий час невідомий`,
  /* check.hour.ending */ (time) => `Кінець інтервалу ${time}`,
  /* check.hour.saved */ (time) => `Збережений час ${time}`,
  /* check.fault_err */ "Несправність активна",
  /* check.fault_warn */ "Попередження активне",
  /* check.fault_past */ "Раніше активна",
  /* check.fault_none */ "Активних немає",
  /* check.fault_unknown */ "Невідомо",
  /* check.fault_past_unknown */ "Була · стан невідомий",
  /* check.fault_since_short */ (d) => `вже ${d}`,
  /* check.fault_ago_short */ (d) => `${d} тому`,
  /* check.fault_hero_ok */ (d) => `За ${d} з 24 год спостереження несправностей чи попереджень не зафіксовано.`,
  /* check.fault_latched_only */ "Тепловий насос повідомляє збережений прапорець несправності; жоден епізод із міткою часу не потрапив у записане 24-год вікно.",
  /* check.fault_unit_outdoor */ "Зовнішній блок",
  /* check.fault_unit_indoor */ "Внутрішній блок",
  /* check.fault_unit_both */ "Зовнішній + внутрішній",
  /* check.fault_secondary */ (s) => `Також активне: ${s}`,
  /* check.fault_stop_ongoing */ "активна",
  /* check.fault_stop_unknown */ "неясно",
  /* check.fault_col_code */ "Код",
  /* check.fault_col_meaning */ "Значення",
  /* check.fault_ok_label */ "Без несправностей",
  /* check.fault_gap_label */ "Без виміру",
  /* check.fault_severity_caution */ "Застереження",
  /* check.retry_seen */ "Зростання",
  /* check.retry_none */ "Без зростання",
  /* check.retry_hero_none */ (d) => `Жоден із п’яти захисних лічильників не зріс за ${d} порівнянного спостереження.`,
  /* check.retry_hero_none_short */ "Жоден із п’яти захисних лічильників не зріс у порівнянних вимірах.",
  /* check.retry_hero_seen */ (d) => `Зафіксовано зростання захисного лічильника за ${d} порівнянного спостереження.`,
  /* check.retry_hero_seen_short */ "Зафіксовано зростання захисного лічильника в порівнянних вимірах.",
  /* check.retry_hero_collecting */ "Очікування послідовних читабельних вимірів усіх п’яти лічильників і стану компресора.",
  /* check.retry_counters_legacy */ "Щонайменше один лічильник зріс, але цей знімок не вказує який.",
  /* check.retry_monitored */ "Контрольовані зони захисту",
  /* check.retry_counter.discharge_temp */ "Темп. нагнітання",
  /* check.retry_counter.inv_current */ "Струм інвертора",
  /* check.retry_counter.high_pressure */ "Високий тиск",
  /* check.retry_counter.low_pressure */ "Низький тиск",
  /* check.retry_counter.fin_temp */ "Радіатор інвертора",
  /* service.flow.comp */ "1. Компресор",
  /* service.flow.high */ "2. Високий т.",
  /* service.flow.valve */ "3. Клапан",
  /* service.flow.low */ "4. Низький т.",
  /* service.stage.comp */ "1. Компресор",
  /* service.stage.high */ "2. Сторона високого тиску",
  /* service.stage.valve */ "3. Розширювальний клапан",
  /* service.stage.low */ "4. Сторона низького тиску",
  /* service.metric.comp */ "Компресор",
  /* service.metric.disch */ "Температура нагнітання",
  /* service.metric.eev */ "Команда розширювального клапана",
  /* service.metric.hp */ "Високий тиск",
  /* service.metric.lp */ "Низький тиск",
  /* service.diffs.title */ "Різниці температур (оцінка)",
  /* service.diffs.note */ "Різниці тиск-насичення з одного циклу опитування за парами каталогу. Розташування датчиків окремо не перевірене; від’ємні значення залишаються видимими. Без нормального діапазону й оцінки заправки.",
  /* service.metric.sat_water */ "Нас. − вода на виході (оцін.)",
  /* service.metric.sat_liq */ "Нас. − рідина внутр. (R3T)",
  /* service.metric.suc_low_sat */ "Всмокт. − нас. низьк. тиску (оцін.)",
  /* service.metric.disch_high_sat */ "Нагнітання − нас. висок. тиску",
  /* check.hydronic.agree_labels */ "Лише насос R1T−R4T|Лише насос R2T−R1T|Стан узгодження|Межі узгодження",
  /* check.hydronic.agree_reasons */ "Потік нижче 5,0 л/хв|Компресор працює|Нагрівач активний або неясний|Триходовий клапан перемкнуто|Температури не усталені",
  /* check.hydronic.agree_limits */ "R2T недоступний|Шлях ГВП включено",
  /* check.hydronic.agree_meta */ "вікон|показів|Лише пасивне узгодження; не калібрування; зовнішнє тепло не виключено.",
  /* service.metric.range */ (a, b, c, d) => `мін. ${a} · середнє ${b} · макс. ${c} ${d}`,
  /* service.metric.mean */ (v, u) => `сер. ${v} ${u}`,
  /* service.metric.minmax */ (a, b, u) => `мін. ${a} · макс. ${b} ${u}`,
  /* service.metric.samples */ n => `Кількість прийнятих показів: ${n}`,
  /* service.metric.input_none */ "Вхід не вибрано",
  /* service.metric.meta_limit */ "Кількість — це прийняті покази, а не охоплення часу. Вибраний вхід не доводить поточного показу.",
  /* service.eev.note */ "Лише команда · не виміряне положення",
  /* service.limits.title */ "Лічильники показів і межі",
  /* service.limit.special_phases_unavailable */ "Сигнали фаз контролера",
  /* service.limit.temperature_context_incomplete */ "Темп. всмокт./рідини",
  /* service.limit.pressure_sides_incomplete */ "Обидві сторони тиску",
  /* service.limit.outdoor_context_incomplete */ "Темп. зовн. повітря/випарника",
  /* service.row.limits */ "Неповний контекст:",
  /* check.detail.period_label */ "Період даних:",
  /* check.detail.period */ (a) => `${a}, максимум 24 h; можливі прогалини`,
  /* check.detail.age_label */ "Вік останнього вимірювання:",
  /* check.detail.fault.ok */ "Немає поточного чи збереженого повідомлення в читабельних сигналах несправностей.",
  /* check.defrost.normal */ "За холодної вологої погоди короткі цикли розморожування є звичними. Частка розморожування показує, яка частина часу роботи компресора з відомим станом розморожування припала на розморожування.",
  /* check.defrost.modbus.about */ "Modbus використовує спільний сигнал для розморожування та підготовки до повторного запуску компресора.",
  /* check.defrost.modbus.normal */ "За усталеної роботи сигнал вимкнений. Він може вмикатися в обох фазах.",
  /* check.defrost.starts_label */ "Зафіксовані початки розморожування",
  /* check.defrost.share */ "Частка розморожування",
  /* check.defrost.notice */ "Висока частка розморожування",
  /* check.detail.pressure.info */ "Низький",
  /* check.detail.pressure.warn */ "Критичний",
  /* check.detail.pressure.ok */ "Норма",
  /* check.pressure.finding */ "Підтверджений результат",
  /* check.pressure.sustained */ (a) => `Тиск не вище ${a} протягом щонайменше 60 секунд поспіль.`,
  /* check.pressure.clear */ "Тривалий низький тиск не підтверджено.",
  /* check.pressure.rules */ "Як оцінюється тиск?",
  /* check.pressure.unavailable */ "Діагностика тиску X10A недоступна.",
  /* check.pressure.pending */ "Показник у критичному діапазоні. Тривалість поки невідома.",
  /* check.detail.source_stale */ "Немає свіжого зразка X10A; поточний стан невідомий. Історію збережено.",
  /* check.detail.current_label */ "≤1,0 bar низький",
  /* check.detail.minimum_time_label */ "≤0,5 bar критичний",
  /* check.detail.coverage_missing */ (a) => `Бракує читабельного часу: ${a} s.`,
  /* values.waiting */ "Очікування першого опитування…",
  /* values.sg_x10a_mode */ "Режим Smart Grid (контакти X10A)",
  /* group.Operation */ "Робота",
  /* group.Domestic hot water */ "Гаряче водопостачання",
  /* group.Water circuit */ "Водяний контур",
  /* group.Refrigerant / outdoor */ "Холодоагент / зовнішній блок",
  /* group.Electrical */ "Електрична частина",
  /* group.Device */ "Пристрій",
  /* group.Other values */ "Інші значення",
  /* group.Protection */ "Захист",
  /* group.Values */ "Значення",
  /* state.on */ "УВІМК.",
  /* state.off */ "ВИМК.",
  /* enum.auto */ "Автоматично",
  /* enum.heating */ "Опалення",
  /* enum.cooling */ "Охолодження",
  /* enum.no_error */ "Без помилки",
  /* enum.fault */ "Несправність",
  /* enum.warning */ "Попередження",
  /* enum.space_heating */ "Опалення приміщення",
  /* enum.dhw */ "ГВП",
  /* enum.free_running */ "Вільна робота",
  /* enum.forced_off */ "Примусово вимкнено",
  /* enum.recommended_on */ "Рекомендовано ввімкнути",
  /* enum.forced_on */ "Примусово ввімкнено",
  /* enum.space_cooling */ "Охолодження приміщень",
  /* enum.none */ "Немає",
  /* enum.reduced */ "Обмежений",
  /* enum.automatic */ "Автоматичний",
  /* enum.manual */ "Ручний",
  /* enum.actuator */ "Привід",
  /* enum.tank_heat_up */ "Нагрівання бака",
  /* a4.quiet_selection */ "Вибір тихого режиму",
  /* a4.heating_offset */ "Погодозалежна корекція опалення, головна зона",
  /* a4.imposed_power_limit */ "Задане обмеження потужності",
  /* a4.pre_phe_outdoor */ "Температура води перед зовнішнім пластинчастим теплообмінником",
  /* a4.main_target */ "Цільова температура опалення/охолодження, головна зона",
  /* a4.quiet_help */ "Вибирає Вимкнено, Автоматичний або Ручний тихий режим. Не повідомляє, чи тихий режим зараз активний; вибраний рівень або розклад може й надалі передбачати Вимкнено.",
  /* a4.current_help */ "Повідомляє Немає, Опалення або Охолодження для кліматизації приміщень. Читайте разом із прапорцем нормальної роботи; це не доводить, що компресор працює.",
  /* a4.limit_help */ "Задане обмеження електричної потужності, а не виміряне споживання. Робота захисних функцій може перевищувати це налаштування.",
  /* a4.demand_help */ "Повідомляє Вільна робота, Примусово вимкнено, Примусово ввімкнено, Рекомендовано ввімкнути або Обмежений як реакцію на енергетичний запит. Ці числові коди відрізняються від налаштованого вибору Smart Grid.",
  /* a4.operation_help */ "Повідомляє Зупинка, Нагрівання бака, Опалення приміщення, Охолодження приміщення або Робота приводу. Це повідомлений стан, а не доказ корисної теплопередачі.",
  /* a4.heating_offset_help */ "Зсуває погодозалежну криву опалення головної зони в кельвінах. Це зміщення, а не виміряна температура чи повна задана температура води.",
  /* a4.pre_phe_outdoor_help */ "Температура води перед зовнішнім пластинчастим теплообмінником. Це датчик з боку води, а не температура зовнішнього повітря чи холодоагенту.",
  /* a4.flow_help */ "Масштабування витрати Altherma 4 не перевірено. Значення в L/min використовує наявне перетворення; перед оцінкою продуктивності порівняйте його з показом установки.",
  /* a4.pump_help */ "Посібник Altherma 4 називає швидкість насоса, але вказує L/min. Одиниця % тут є неперевіреним припущенням; порівняйте з показом установки.",
  /* a4.pressure_help */ "Масштабування тиску Altherma 4 не перевірено. Значення в bar використовує наявне перетворення; перед оцінкою тиску порівняйте його з показом установки.",
  /* a4.demand_response */ "Режим реагування на попит",
  /* a4.unit_operation */ "Робочий стан блока",
  /* a4.cooling_offset */ "Погодна корекція охолодження, головна зона",
  /* a4.add_target */ "Ціль опалення/охолодження, додаткова зона",
  /* a4.abnormality_counter */ "Лічильник аномалій користувача",
  /* a4.cooling_offset_help */ "Зсуває погодну криву охолодження головної зони в кельвінах. Це корекція, а не виміряна температура чи повна ціль води.",
  /* a4.abnormality_help */ "Накопичений лічильник користувацьких аномалій блока. Незмінне ненульове значення відображає минулі події, а не активну несправність; перевірте стан діагностики й код помилки.",
  /* enum.unknown */ (n) => `Невідомо (${n})`,
  /* chip.space_on */ "Контур УВІМК.",
  /* chip.space_off */ "Контур ВИМК.",
  /* chip.quiet */ "Тихий",
  /* schem.sg_boost */ "ПІДСИЛ.",
  /* sg.mode0 */ "Вільна робота",
  /* sg.mode1 */ "Примусово вимкнено",
  /* sg.mode2 */ "Рекомендовано ввімкнути",
  /* sg.mode3 */ "Примусово ввімкнено",
  /* schem.to_dhw */ "3WV → ГВП",
  /* schem.to_space */ "3WV → дім",
  /* normal.label */ "Норма:",
  /* meaning.label */ "Як це читати:",
  /* hist.title */ "Останні 24 години",
  /* hist.recorded */ (h) => `Записано · ${h} год`,
  /* hist.now */ "зараз",
  /* hist.ago */ (h) => `${h} год тому`,
  /* hist.retained */ "Останній отриманий вимір",
  /* hist.before_retained */ (h) => `${h} год до останнього отриманого виміру`,
  /* hist.loading */ "Завантаження тенденції…",
  /* hist.none */ "Записаних показів ще немає.",
  /* hist.err */ "Тенденція недоступна.",
  /* hist.gaps */ (n) => `${n} ${ukNoun(n, "пропуск", "пропуски", "пропусків")} — не виміряно`,
  /* hist.nm */ "не виміряно",
  /* hist.rel */ (h) => `${h} год тому`,
  /* hist.held */ "зовнішній блок не працює",
  /* hist.heldnote */ (h) => `${h} год без роботи — не виміряно`,
  /* hist.aria */ (l) => `${l} — тенденція за 24 години. Клавіші зі стрілками озвучують окремі зразки.`,
  /* hist.aria_pinned */ (l, r) => `${l} — тенденція за 24 години. Закріплене значення: ${r}. Торкніться ще раз, щоб скасувати.`,
  /* hist.pin_hint */ "торкніться, щоб закріпити",
  /* hist.duration_min */ (m) => `${m} хв`,
  /* hist.duration_h */ (h) => `${h} год`,
  /* hist.duration_hm */ (h, m) => `${h} год ${m} хв`,
  /* hist.duration_sec */ (s) => `${s} с`,
  /* hist.state_phase_run */ (state, when, d) => `${state}\n${when} · прибл. ${d}`,
  /* hist.state_active */ "Активно",
  /* hist.state_off */ "Вимкнено",
  /* val.since */ (d) => `протягом ${d}`,
  /* val.since_min */ (d) => `\u2265 ${d}`,
  /* val.since_gap */ (d) => `${d} із цього не спостерігалося`,
  /* hist.modbus_plateau */ (when, d) => `регістр не змінювався ${when} · прибл. ${d} · вік вимірювання невідомий`,
  /* hist.boost_total */ (d) => `Підсилення активне · ${d}`,
  /* hist.boost_none */ "У записаному періоді підсилення не було.",
  /* hist.boost_ago_range */ (a, b) => `${a}–${b} год тому`,
  /* hist.boost_active */ "Підсилення активне",
  /* hist.boost_inactive */ "Підсилення вимкнено",
  /* hist.boost_aria */ ukAria("стану Smart Grid з усіма чотирма режимами"),
  /* hist.defrost_total */ (d) => `5-хвилинні блоки з відтаванням · ${d}`,
  /* hist.defrost_none */ ukNo("циклів відтавання"),
  /* hist.defrost_active */ "Розморожування активне",
  /* hist.defrost_inactive */ "Розморожування вимкнено",
  /* hist.defrost_aria */ ukAria("відтавання"),
  /* hist.quiet_total */ uk5m("Спостерігався активний тихий режим"),
  /* hist.quiet_none */ ukNo("інтервалів тихого режиму"),
  /* hist.quiet_active */ "Тихий режим активний",
  /* hist.quiet_inactive */ "Тихий режим вимкнено",
  /* hist.quiet_aria */ ukAria("тихого режиму"),
  /* hist.heater_total */ uk5m("Спостерігався активний нагрівач"),
  /* hist.heater_none */ ukNo("використання нагрівача бака"),
  /* hist.heater_active */ "Нагрівач активний",
  /* hist.heater_inactive */ "Нагрівач вимкнено",
  /* hist.heater_aria */ ukAria("нагрівача бака"),
  /* hist.preheat_total */ uk5m("Спостерігався активний попередній нагрів бака"),
  /* hist.preheat_none */ ukNo("попереднього нагрівання бака"),
  /* hist.preheat_active */ "Попередній нагрів бака активний",
  /* hist.preheat_inactive */ "Попередній нагрів бака вимкнено",
  /* hist.preheat_aria */ ukAria("попереднього нагріву бака за X10A"),
  /* hist.disinfection_total */ uk5m("Спостерігалося активне знезараження"),
  /* hist.disinfection_none */ ukNo("знезараження"),
  /* hist.disinfection_active */ "Знезараження активне",
  /* hist.disinfection_inactive */ "Знезараження вимкнено",
  /* hist.disinfection_aria */ ukAria("знезараження HomeHub"),
  /* hist.buh_total */ uk5m("Спостерігався активний резервний нагрівач"),
  /* hist.buh_none */ ukNo("використання резервного нагрівача"),
  /* hist.buh_active */ "Резервний нагрівач активний",
  /* hist.buh_inactive */ "Резервний нагрівач вимкнено",
  /* hist.buh_step1 */ "Ступінь 1",
  /* hist.buh_step2 */ "Ступінь 2",
  /* hist.buh_aria */ ukAria("резервного нагрівача"),
  /* hist.valve_dhw_total */ (d) => `ГВП · ${d}`,
  /* hist.valve_space_total */ (d) => `Контур дому · ${d}`,
  /* hist.valve_none */ ukNo("положення ГВП"),
  /* hist.valve_dhw */ "ГВП",
  /* hist.valve_space */ "Контур дому",
  /* hist.valve_aria */ ukAria("триходового клапана"),
  /* hist.circ_total */ uk5m("Спостерігалася робота насоса"),
  /* hist.circ_none */ ukNo("роботи насоса"),
  /* hist.circ_on */ "Працює",
  /* hist.circ_off */ "Зупинено",
  /* hist.circ_unavailable */ "Недоступно",
  /* hist.circ_gaps */ (n) => `${n} ${ukNoun(n, "недоступний інтервал", "недоступні інтервали", "недоступних інтервалів")}`,
  /* hist.circ_aria */ ukAria("циркуляційного насоса"),
  /* hist.valve2_on_total */ (d) => `Вихід 2WV УВІМК. · ${d}`,
  /* hist.valve2_off_total */ (d) => `Вихід 2WV ВИМК. · ${d}`,
  /* hist.valve2_on */ "Вихід 2WV УВІМК.",
  /* hist.valve2_off */ "Вихід 2WV ВИМК.",
  /* hist.valve2_none */ "У вибраному періоді не записано стан УВІМК. для виходу двоходового клапана.",
  /* hist.valve2_aria */ ukAria("виходу двоходового клапана"),
  /* hist.flow_switch_total */ uk5m("Стан X10A УВІМК."),
  /* hist.flow_switch_on */ "Стан X10A УВІМК.",
  /* hist.flow_switch_off */ "Стан X10A ВИМК.",
  /* hist.flow_switch_none */ "У вибраному періоді для цього стану X10A не записано стан УВІМК.",
  /* hist.flow_switch_aria */ ukAria("реле потоку води"),
  /* hist.comp_total */ (d, n) => `Компресор · ${d} · ${n} ${n === 1 ? "фаза" : "фаз"}`,
  /* hist.comp_none */ ukNo("роботи компресора"),
  /* hist.comp_active */ "Компресор працює",
  /* hist.comp_inactive */ "Компресор вимкнено",
  /* hist.comp_aria */ ukAria("компресора HomeHub"),
  /* hist.mb_defrost_total */ (d) => `Розморожування / перезапуск · ${d}`,
  /* hist.mb_defrost_none */ ukNo("фаз розморожування або перезапуску"),
  /* hist.mb_defrost_active */ "Розморожування / перезапуск",
  /* hist.mb_defrost_inactive */ "Норма / простій",
  /* hist.mb_defrost_aria */ ukAria("розморожування/перезапуску HomeHub"),
  /* hist.pump_total */ (d) => `Насос · ${d}`,
  /* hist.pump_none */ ukNo("роботи циркуляційного насоса"),
  /* hist.pump_active */ "Насос працює",
  /* hist.pump_inactive */ "Насос вимкнено",
  /* hist.pump_aria */ ukAria("циркуляційного насоса HomeHub"),
  /* toast.saved */ "Збережено",
  /* toast.no_changes */ "Змін немає",
  /* toast.reboot */ "Перезапуск — повторне підключення…",
  /* toast.rebooted */ "Перезапущено — підключіться до пристрою знову",
  /* board.draft_stale */ "Налаштування плати змінилися. Відкрийте редактор знову перед збереженням.",
  /* toast.busy_retry */ "Пристрій зайнятий — повторіть за мить",
  /* toast.unreachable */ "Не вдалося зв’язатися з пристроєм",
  /* toast.rejected */ "Відхилено",
  /* toast.applying */ "Остання зміна ще застосовується…",
  /* toast.check_wifi */ "Перевірте налаштування WiFi",
  /* toast.check_broker */ "Перевірте адресу брокера",
  /* toast.check_syslog_port */ "Перевірте порт Syslog",
  /* toast.verifying_mqtt */ "Перевірка з’єднання MQTT…",
  /* toast.saving_syslog */ "Збереження налаштувань Syslog…",
  /* toast.saving_ntp */ "Збереження налаштувань NTP…",
  /* toast.trying_pins */ "Перевірка контактів…",
  /* toast.saving_board */ "Збереження апаратної конфігурації плати…",
  /* ota.uptodate */ "актуальна версія",
  /* ota.check_failed */ "перевірка не вдалася",
  /* ota.starting */ "запуск…",
  /* ota.pct */ (p) => `${p}%`,
  /* ota.rebooting */ "перезапуск…",
  /* ota.failed */ "оновлення не вдалося",
  /* ota.timeout */ "час очікування минув",
  /* ota.cancelled */ "скасовано",
  /* ota.busy */ "пристрій зайнятий",
  /* ota.replaced */ "Операцію оновлення змінено — перевірте ще раз",
  /* ota.unreachable */ "пристрій недоступний",
  /* ota.active_title */ "Оновлення прошивки",
  /* ota.active_sub */ (detail) => `Триває встановлення · ${detail}`,
  /* ota.active_sub_cached */ (detail) => `Триває встановлення · ${detail} · останній отриманий стан`,
  /* ota.snapshot_title */ "Оновлення прошивки",
  /* ota.snapshot_label */ "Стан даних",
  /* ota.snapshot_value */ "Знімок",
  /* ota.snapshot_help */ "Останній отриманий стан перед цим перезавантаженням сторінки. Під час встановлення поточні дані можуть призупинитися; налаштування залишаються заблокованими до перезапуску.",
  /* ota.reload_hint */ "встановлено — перезавантажте сторінку",
  /* ota.dialog_title */ "Оновлення прошивки",
  /* ota.switch_title */ "Змінити версію прошивки",
  /* ota.changes_title */ "Зміни в цьому оновленні",
  /* ota.no_changes */ "Для цього оновлення не надано журнал змін.",
  /* ota.install_help */ "Пристрій завантажить і встановить підписаний образ, а потім перезапуститься. Якщо нова прошивка не зможе вийти в мережу, пристрій автоматично відновить поточну збірку.",
  /* ota.switch_help */ "Ця збірка старіша, оскільки вибрано інший канал оновлень. Її підпис перевіряється перед установленням. Якщо старіша збірка не зможе вийти в мережу, пристрій автоматично відновить поточну збірку.",
  /* ota.install */ "Установити оновлення",
  /* ota.switch */ "Установити старішу збірку",
  /* aria.ota */ "Перевірити оновлення прошивки",
  /* ota.title_check */ "Торкніться, щоб перевірити оновлення прошивки",
  /* ota.title_avail */ (v) => `Доступне оновлення v${v} — торкніться, щоб установити`,
  /* mq.err_format */ "Введіть вузол:порт — напр. 192.168.1.10:1883 — або mqtts://host:8883 для TLS",
  /* sl.err_port */ "Порт має бути цілим числом від 1 до 65535 (напр. logs.example.com:514).",
  /* btn.saving */ "Збереження…",
  /* btn.verifying */ "Перевірка…",
  /* btn.save */ "Зберегти",
  /* btn.cancel */ "Скасувати",
  /* btn.close */ "Закрити",
  /* schem.card_aria */ "Жива схема системи: зовнішній блок, холодильний контур, пластинчастий теплообмінник, водяний контур з резервним нагрівачем і 3-ходовим клапаном, бак ГВП і контур дому",
  /* schem.group_aria */ "Жива схема системи — виберіть значення або компонент для пояснення",
  /* schem.outdoor_unit */ "ЗОВНІШНІЙ БЛОК",
  /* schem.defrost_pill */ "відтавання",
  /* schem.outdoor */ "Надворі",
  /* insp.close */ "Закрити",
  /* schem.defrost_transfer */ "Під час підтвердженого розморожування тепло може переходити від води до холодоагенту. Труби показують цей напрямок лише тоді, коли його підтверджують поточна витрата води й температури.",
  /* schem.leaving_water */ "R1T",
  /* schem.dhw_tank */ "БАК ГВП",
  /* schem.set */ "задано",
  /* schem.bsh_label */ "Ел. нагрівач",
  /* schem.space_circuit */ "КОНТУР ДОМУ",
  /* schem.heating */ "ОПАЛЕННЯ",
  /* schem.cooling */ "ОХОЛОДЖЕННЯ",
  /* schem.pump */ "НАСОС",
  /* schem.return */ "R4T",
  /* schem.room */ "Кімната",
  /* schem.flow_rate */ "витрата",
  /* schem.water_press */ "тиск води",
  /* schem.r2t */ "R2T",
  /* schem.r3t */ "R3T",
  /* schem.flow_switch */ "РЕЛЕ ПОТ.",
  /* schem.valve2 */ "2WV",
  /* wifi.title */ "Налаштування WiFi",
  /* wifi.ssid */ "Мережа WiFi (SSID)",
  /* wifi.pass */ "Пароль WiFi",
  /* wifi.err_ssid */ "SSID має містити від 1 до 32 байтів UTF-8",
  /* wifi.err_pass */ "Пароль має бути порожнім (відкрита мережа) або містити від 8 до 63 байтів UTF-8",
  /* wifi.hint */ "Введіть назву мережі WiFi. Якщо пристрій не зможе підключитися, він автоматично відновить попередні налаштування WiFi.",
  /* mqtt.title */ "Брокер MQTT",
  /* mqtt.hostport */ "Вузол : порт",
  /* mqtt.user */ "Ім’я користувача · необов’язково",
  /* mqtt.pass */ "Пароль · необов’язково",
  /* mqtt.clear */ "Видалити збережені облікові дані — підключатися анонімно",
  /* mqtt.hint */ "Ім’я користувача або пароль потребує зашифрованого з’єднання TLS (mqtts://, наприклад mqtts://host:8883). Залиште вузол порожнім, щоб вимкнути MQTT.",
  /* mqtt.base */ "Базова тема",
  /* mqtt.base_hint */ "Одна базова тема на пристрій. Другій платі на цьому брокері потрібна власна тема, інакше обидві спільно використовуватимуть теми, метрики й пристрій Home Assistant. Зміна перейменує цю інсталяцію в Home Assistant і залишить старі збережені теми на брокері.",
  /* err.mqtt_base_too_long */ "Базова тема надто довга.",
  /* err.mqtt_base_wildcard */ "Базова тема не може містити + або # — це символи підстановки підписки, і брокер не дозволяє публікувати в такі теми.",
  /* err.mqtt_base_reserved */ "Базова тема не може починатися з $ — це дерево належить самому брокеру.",
  /* err.mqtt_base_slash */ "Базова тема не може починатися або закінчуватися скісною рискою.",
  /* err.mqtt_base_control */ "Базова тема не може містити керівних символів.",
  /* err.mqtt_base_space */ "Базова тема не може містити пробілів.",
  /* err.mqtt_base_empty_segment */ "Базова тема не може містити порожній сегмент (//).",
  /* err.mqtt_base_not_sluggable */ "Базова тема має містити принаймні одну літеру або цифру — вона стає ідентифікатором пристрою цієї інсталяції в Home Assistant, без цього два пристрої конфліктуватимуть.",
  /* mqtt.err.waiting_x10a */ "Відповіді теплового насоса через X10A ще немає — перевірте проводку, GND і контакти RX/TX.",
  /* mqtt.err.task_alloc */ "Не вдалося запустити задачу MQTT — перезапустіть пристрій і перевірте діагностику.",
  /* mqtt.err.transport */ "Не вдалося встановити з’єднання TLS/TCP із брокером.",
  /* mqtt.err.refused */ "Брокер відхилив з’єднання — перевірте ім’я користувача й пароль.",
  /* mqtt.err.connection */ "Не вдалося підключитися до брокера MQTT.",
  /* dyn.state_gate */ "Стан системи невідомий",
  /* dyn.state_mode */ "Режим опалення/охолодження невідомий",
  /* env.title */ "Зовнішній датчик",
  /* env.card */ "Зовнішній клімат",
  /* env.none */ "Без датчика",
  /* env.temperature */ "Температура",
  /* env.humidity */ "Вологість",
  /* env.pressure */ "Атмосферний тиск",
  /* env.sensor_state */ "Датчик",
  /* env.live */ "Поточні дані",
  /* env.collecting */ "Збирання…",
  /* env.history_title */ "Вимірювання ENV III",
  /* env.history_help */ "Температура, вологість і атмосферний тиск зберігаються на ESP32 як ковзні 24-годинні тенденції з п’ятихвилинними інтервалами.",
  /* env.history_scales */ "окремі шкали",
  /* env.unavailable */ "Датчик недоступний",
  /* env.err_pins */ "SDA й SCL мають бути різними допустимими контактами",
  /* env.saving */ "Збереження конфігурації зовнішнього датчика…",
  /* env.checking */ "Перевірка ENV III…",
  /* env.err_not_reachable */ "ENV III зараз недоступний на цих контактах SDA/SCL.",
  /* env.err_sht30 */ "Датчик температури/вологості ENV III недоступний на цих контактах.",
  /* env.err_qmp6988 */ "Датчик тиску ENV III недоступний на цих контактах.",
  /* env.err_disable_first */ "Перш ніж змінювати контакти SDA/SCL, виберіть «Без датчика» й збережіть.",
  /* env.pins_hint */ "SDA = дані (жовтий провід Grove); SCL = тактова лінія (білий провід Grove). Якщо вибрані GPIO переплутано, прошивка перевірить зворотний порядок і автоматично збереже робоче призначення.",
  /* env.atoms3_header_hint */ "AtomS3 Lite: використовуйте два із запропонованих контактів — на роз’ємі корпусу доступні GPIO5–GPIO8 і GPIO38. Порт Grove (GPIO2/1) з’являється лише тоді, коли його не використовує зв’язок X10A: одна контактна площадка не може одночасно обслуговувати послідовний зв’язок і шину I2C. GPIO39 недоступний для ENV III.",
  /* circ.title */ "Джерело циркуляційного насоса",
  /* circ.row */ "Циркуляційний насос ГВП",
  /* circ.default_name */ "Циркуляційний насос",
  /* circ.name */ "Назва",
  /* circ.topic */ "Тема MQTT",
  /* circ.power_path */ "Шлях JSON потужності",
  /* circ.time_path */ "Шлях JSON часової мітки",
  /* circ.power_help */ "Фактична активна потужність у ватах; вихід реле не використовується.",
  /* circ.time_help */ "Час вимірювання у форматі RFC3339 або секунд Unix.",
  /* circ.on_threshold */ "УВІМК. від · Вт",
  /* circ.off_threshold */ "ВИМК. до · Вт",
  /* circ.max_age */ "Максимальний вік · секунди",
  /* circ.confirm */ "Підтвердження · секунди",
  /* circ.hint */ "Лише читання. Під час першого збереження перевіряється одне свіже значення MQTT, розетка ніколи не перемикається.",
  /* circ.settings_help */ "Плата співвідносить фактичну потужність насоса з чистими одногодинними вікнами охолодження бака. Вона лише спостерігає й ніколи не перемикає розетку.",
  /* circ.not_configured */ "Не налаштовано",
  /* circ.unavailable */ "Недоступно",
  /* circ.broker_off */ "Немає брокера MQTT",
  /* circ.running */ "Працює",
  /* circ.stopped */ "Зупинено",
  /* circ.checking */ "Перевірка",
  /* circ.stale */ "Застаріле",
  /* circ.waiting */ "Очікування повідомлення",
  /* circ.detail.source */ "Джерело",
  /* circ.detail.power */ "Активна потужність",
  /* circ.detail.state */ "Визначений стан",
  /* circ.detail.age */ "Вік вимірювання",
  /* circ.delete */ "Видалити",
  /* circ.deleting */ "Видалення…",
  /* circ.deleted */ "Джерело циркуляційного насоса видалено",
  /* circ.saved */ "Джерело циркуляційного насоса збережено",
  /* circ.test_failed */ "Не отримано придатного для читання свіжого значення потужності насоса",
  /* circ.err_topic */ "Введіть точну тему MQTT без символів підстановки + або #",
  /* circ.err_power_path */ "Введіть шлях JSON активної потужності, наприклад apower",
  /* circ.err_time_path */ "Введіть шлях JSON часової мітки, наприклад aenergy.minute_ts",
  /* circ.err_max_age */ "Максимальний вік має бути цілим числом від 10 до 3600 секунд",
  /* circ.err_confirm */ "Підтвердження має бути цілим числом від 1 до 600 секунд",
  /* circ.err_threshold */ "Пороги потужності можуть мати не більш як один десятковий знак",
  /* circ.err_order */ "Поріг УВІМК. має бути вищим за поріг ВИМК.",
  /* syslog.title */ "Сервер Syslog",
  /* syslog.hostport */ "Вузол : порт",
  /* syslog.hint */ "Введіть ім’я вузла або IP-адресу сервера Syslog і порт. Залиште поле порожнім, щоб вимкнути Syslog.",
  /* ntp.title */ "Сервер NTP",
  /* ntp.server */ "Сервер",
  /* ntp.hint */ "Введіть ім’я вузла або IP-адресу сервера часу. Залиште поле порожнім, щоб скористатися стандартним сервером прошивки.",
  /* homehub.title */ "Modbus",
  /* homehub.host */ "Вузол · IP або ім’я .local",
  /* homehub.port */ "Порт",
  /* homehub.unit */ "Ідентифікатор блока",
  /* homehub.hint */ "Свіжа прошивка один раз автоматично виконує пошук під час першого мережевого запуску й зберігає результат. Пошук також можна запустити тут вручну. Збережіть результат або введіть адресу самостійно. Збереження порожньої адреси назавжди вимикає HomeHub: не буде ані майбутнього автоматичного пошуку, ані запитів Modbus, ані залежної діагностики. Стандартний порт — 502, ідентифікатор блока — 1. Це вікно налаштовує лише джерело даних і не надає керування тепловим насосом.",
  /* hh.search */ "Пошук",
  /* hh.searching */ "Пошук…",
  /* hh.found */ (host) => `HomeHub знайдено: ${host}`,
  /* hh.not_found */ "HomeHub не знайдено — введіть адресу вручну.",
  /* hh.saved */ "Налаштування Modbus збережено",
  /* hh.err_port */ "Порт має бути від 1 до 65535",
  /* hh.err_unit */ "Ідентифікатор блока має бути від 1 до 247",
  /* board.title */ "Обладнання плати",
  /* board.ledtype */ "Індикатор стану",
  /* board.none */ "Немає",
  /* board.reset_section */ "Кнопка скидання",
  /* board.env3_section */ "ENV III · Зовнішній датчик",
  /* board.preset */ "Плата",
  /* board.preset_custom */ "Інша",
  /* board.not_selected */ "Не вибрано",
  /* board.led_gpio */ "Звичайний світлодіод (GPIO)",
  /* board.led_ws2812 */ "Адресний RGB (WS2812)",
  /* board.ledpin */ "Контакт світлодіода",
  /* board.btnpin */ "Контакт кнопки скидання",
  /* board.ledlegend_rgb */ "Кольори й режими блимання індикатора",
  /* board.ledlegend_gpio */ "Режими блимання індикатора",
  /* board.led_rgb_off */ "Вимкнено — жодна мережа не активна.",
  /* board.led_rgb_setup */ "Синій, повільно блимає — портал налаштування активний.",
  /* board.led_rgb_connecting */ "Жовтий, швидко блимає — підключення до мережі.",
  /* board.led_rgb_healthy */ "Зелений, світиться постійно — X10A і, якщо налаштовано, MQTT підключені.",
  /* board.led_rgb_bus_down */ "Червоний, подвійний спалах — X10A від’єднано або режим відновлення.",
  /* board.led_rgb_mqtt_down */ "Помаранчевий, блимає — X10A підключено, MQTT від’єднано.",
  /* board.led_rgb_wipe_armed */ "Червоний, дуже швидко блимає — стирання підготовлено; відпустіть, щоб скасувати.",
  /* board.led_rgb_wiping */ "Білий, світиться постійно — скидання/стирання даних; не від’єднуйте живлення.",
  /* board.led_gpio_off */ "Вимкнено — жодна мережа не активна.",
  /* board.led_gpio_setup */ "Повільно блимає — портал налаштування активний.",
  /* board.led_gpio_connecting */ "Швидко блимає — підключення до мережі.",
  /* board.led_gpio_healthy */ "Світиться постійно — X10A і, якщо налаштовано, MQTT підключені.",
  /* board.led_gpio_bus_down */ "Подвійний спалах — X10A від’єднано або режим відновлення.",
  /* board.led_gpio_mqtt_down */ "Блимає із середньою швидкістю — X10A підключено, MQTT від’єднано.",
  /* board.led_gpio_wipe_armed */ "Дуже швидко блимає — стирання підготовлено; відпустіть, щоб скасувати.",
  /* board.led_gpio_wiping */ "Після швидкого блимання світиться — скидання/стирання даних; не від’єднуйте живлення.",
  /* board.ledinv */ "Активний низький рівень (світлодіод світиться, коли на контакті LOW)",
  /* board.btninv */ "Активний низький рівень (кнопка замикає контакт на GND)",
  /* board.hint */ "Скидання до заводських налаштувань: утримуйте кнопку 5 с. Якщо журнал історії не готовий, нічого не стирається. Воно стирає налаштування Wi-Fi та інші параметри, записану історію, тривалість станів, необроблений дамп пам’яті після збою та збережений запис для очищення MQTT. Налаштування плати, індикатора стану й кнопки за можливості зберігаються. Через помилку стирання дані можуть бути видалені лише частково. Пристрій перезапуститься лише після успішного завершення всіх кроків стирання. Якщо скидання не почалося або не завершилося, перевірте /diag. Якщо кнопку не підключено, виберіть «Немає».",
  /* card.hardware */ "Обладнання",
  /* card.hw_led */ (pin, kind) => `GPIO${pin} · ${kind}`,
  /* card.hw_btn */ (pin) => `GPIO${pin}`,
  /* card.hw_board_m5stack */ "M5Stack AtomS3 Lite — компактна плата ESP32-S3 із вбудованим RGB-індикатором стану WS2812.",
  /* card.hw_board_seeed */ "Seeed XIAO ESP32-S3 — компактна плата ESP32-S3 від Seeed Studio.",
  /* card.hw_board_other */ (name) => `Вибрана плата: ${name}.`,
  /* card.hw_active_low */ "активний LOW",
  /* card.hw_active_high */ "активний HIGH",
  /* card.hw_led_detail */ (kind, pin, active) => `${kind} на GPIO${pin}${active ? `, ${active}` : ""}.`,
  /* card.hw_led_disabled */ "Не налаштовано.",
  /* card.hw_btn_detail */ (pin, active) => `GPIO${pin}, ${active}.`,
  /* card.hw_btn_disabled */ "Не налаштовано.",
  /* card.hw_env_detail */ (sda, scl) => `SDA на GPIO${sda}, SCL на GPIO${scl}.`,
  /* card.hw_env_disabled */ "Не налаштовано.",
  /* card.firmware */ "Версія",
  /* card.channel */ "Канал оновлень",
  /* card.firmware_help */ "Версія, яка зараз працює на ESP32. Торкніться значення, щоб перевірити вибраний канал оновлень на наявність підписаного образу прошивки.",
  /* card.channel_help */ "Канал стабільних випусків містить опубліковані вручну стабільні версії. Канал розробки відповідає найновішому злиттю, що стосується прошивки. Після зміни каналу перевірка виконується негайно.",
  /* chan.release */ "Стабільний",
  /* chan.dev */ "Розробка",
  /* chan.saved */ (c) => `Канал оновлень: ${c}`,
  /* card.proto_title */ "Протокол",
  /* card.fw_title */ "Прошивка",
  /* settings.diagnostics */ "Діагностика системи",
  /* card.language */ "Мова",
  /* card.language_help */ "Варіант «Браузер» використовує мовні налаштування браузера. Вибрана мова зберігається як фіксована мова інтерфейсу для всього пристрою.",
  /* card.diagnostics */ "Діагностика системи",
  /* card.diagnostics_help */ "Вмикає 24-годинну перевірку системи та необов’язковий моніторинг потужності циркуляційного насоса.",
  /* diagnostics.off */ "Вимкнено",
  /* diagnostics.saved_on */ "Діагностику системи ввімкнено — збирання починається зараз",
  /* diagnostics.saved_off */ "Діагностику системи вимкнено — збирання зупинено",
  /* probe.toggle */ "Діагностика протоколу",
  /* probe.intro */ "Пряме читання сторінки регістрів X10A з необов’язковим перетворенням значення.",
  /* probe.request */ "Запит",
  /* probe.register */ "Регістр",
  /* probe.manual */ "Ручне введення",
  /* probe.page */ "Сторінка регістру",
  /* probe.offset */ "Зміщення в даних",
  /* probe.size */ "Ширина поля",
  /* probe.byte */ "байт",
  /* probe.bytes */ "байти",
  /* probe.converter */ "Перетворювач",
  /* probe.page_help */ "Шістнадцятково або десятково · 0…255",
  /* probe.offset_help */ "Індекс у даних · 0…31",
  /* probe.size_help */ "Байти для декодування",
  /* probe.converter_auto */ "Автоматично",
  /* probe.converter_auto_help */ size=>`Перевіряє всі реалізовані перетворювачі для поля довжиною ${size} байт.`,
  /* probe.conv_raw_byte */ "необроблений байт · 0…255",
  /* probe.conv_unsigned_byte */ "байт без знака",
  /* probe.conv_tenth_byte */ "необроблений байт × 0,1",
  /* probe.conv_unsigned_half_byte */ "байт без знака × 0,5",
  /* probe.conv_signed_raw_le */ "ціле зі знаком · little-endian",
  /* probe.conv_signed_raw_be */ "ціле зі знаком · big-endian",
  /* probe.conv_signed_256_le */ "зі знаком ÷ 256 · little-endian",
  /* probe.conv_signed_256_be */ "зі знаком ÷ 256 · big-endian",
  /* probe.conv_signed_tenth_le */ "зі знаком × 0,1 · little-endian",
  /* probe.conv_signed_tenth_be */ "зі знаком × 0,1 · big-endian",
  /* probe.conv_signed_tenth_nodata_le */ "зі знаком × 0,1 · little-endian · 0x8000 = немає даних",
  /* probe.conv_signed_tenth_nodata_be */ "зі знаком × 0,1 · big-endian · 0x8000 = немає даних",
  /* probe.conv_signed_128_le */ "зі знаком ÷ 256 × 2 · little-endian",
  /* probe.conv_signed_128_be */ "зі знаком ÷ 256 × 2 · big-endian",
  /* probe.conv_signed_half_be */ "зі знаком × 0,5 · big-endian",
  /* probe.conv_signed_hundredth_be */ "зі знаком × 0,01 · big-endian",
  /* probe.conv_unsigned_raw_le */ "ціле без знака · little-endian",
  /* probe.conv_unsigned_raw_be */ "ціле без знака · big-endian",
  /* probe.conv_unsigned_half_be */ "без знака × 0,5 · big-endian",
  /* probe.conv_saturation */ "тиск → температура насичення",
  /* probe.conv_raw_fan */ "необроблений байт / ступінь вентилятора",
  /* probe.conv_capacity */ "код потужності внутрішнього блока",
  /* probe.conv_eeprom_digit */ "необроблена цифра EEPROM",
  /* probe.conv_eeprom_pair */ "пара необроблених цифр EEPROM",
  /* probe.conv_bits_high */ "біти 4–6 · 3-бітний лічильник",
  /* probe.conv_bits_low */ "біти 0–2 · 3-бітний лічильник",
  /* probe.conv_operation_mode */ "режим роботи",
  /* probe.conv_error_class */ "клас помилки",
  /* probe.conv_error_code */ "код помилки Daikin",
  /* probe.conv_indoor_mode */ "режим внутрішнього блока · старша тетрада",
  /* probe.conv_hybrid_mode */ "гібридний режим",
  /* probe.conv_bit */ bit=>`біт ${bit} · 0 або 1`,
  /* probe.conv_unknown */ "невідомий перетворювач",
  /* probe.send */ "Прочитати регістр",
  /* probe.querying */ "Виконується запит…",
  /* probe.action_note */ "Один запит за цикл опитування. Під час OTA заблоковано.",
  /* probe.catalog_loading */ "Завантаження активного профілю…",
  /* probe.catalog_empty */ "Визначення регістрів недоступні.",
  /* probe.catalog_error */ "Не вдалося завантажити регістри профілю.",
  /* probe.catalog_profile */ profile=>`Профіль: ${profile}`,
  /* probe.catalog_fallback */ (definition,profile)=>`main/def: ${definition} · профіль: ${profile}`,
  /* probe.response */ "Відповідь",
  /* probe.frame */ "Кадр",
  /* probe.payload */ "Дані",
  /* probe.slice */ "Вибрані байти",
  /* probe.interpretation */ "Тлумачення",
  /* probe.response_for */ reg=>`Відповідь регістру ${reg}`,
  /* probe.payload_marked */ "Дані · вибрані байти позначено",
  /* probe.slice_note */ (offset,size,slice)=>`Зміщення ${offset} · ${size} байт · 0x${String(slice).replace(/\s+/g,"")}`,
  /* probe.full_frame */ "Повний кадр",
  /* probe.decode_value */ "Результат перетворювача",
  /* probe.no_decodes */ "Немає результату перетворювача.",
  /* probe.refused */ "Значення відхилено",
  /* probe.unimplemented */ "Не реалізовано",
  /* probe.aliases */ "також",
  /* probe.invalid */ "Перевірте сторінку, зміщення, ширину поля та перетворювач.",
  /* probe.failed */ "Запит не виконано.",
  /* probe.status_ok */ "Коректна відповідь",
  /* probe.status_busy */ "Зайнято",
  /* probe.status_no_link */ "Немає зв’язку X10A",
  /* probe.status_timeout */ "Час вичерпано",
  /* probe.status_no_reply */ "Немає відповіді",
  /* probe.status_rejected */ "Відхилено",
  /* probe.status_bad_crc */ "Хибна контрольна сума",
  /* probe.status_unexpected_reply */ "Неочікувана відповідь",
  /* probe.status_invalid_length */ "Некоректна довжина",
  /* probe.status_short_reply */ "Часткова відповідь",
  /* probe.status_out_of_bounds */ "Поза даними",
  /* probe.status_error */ "Помилка",
  /* probe.transport_ok */ "Кадр повний і коректний.",
  /* probe.transport_busy */ "Виконується інший запит регістру.",
  /* probe.transport_no_link */ "Зв’язок X10A недоступний.",
  /* probe.transport_timeout */ "Завдання опитування не виконало запит вчасно.",
  /* probe.transport_no_reply */ "Байти відповіді не отримано.",
  /* probe.transport_rejected */ "Блок відхилив цю сторінку регістрів.",
  /* probe.transport_bad_crc */ "Відповідь отримано; контрольна сума некоректна.",
  /* probe.transport_unexpected_reply */ "Відповідь належить іншій сторінці регістрів.",
  /* probe.transport_invalid_length */ "Відповідь містить некоректну довжину кадру.",
  /* probe.transport_short_reply */ "Отримано лише частину відповіді.",
  /* probe.transport_out_of_bounds */ "Запитані байти лежать поза цими даними.",
  /* probe.transport_error */ "Запит не виконано.",
  /* lang.auto */ "Браузер",
  /* lang.de */ "Deutsch",
  /* lang.en */ "English",
  /* lang.es */ "Español",
  /* lang.fr */ "Français",
  /* lang.it */ "Italiano",
  /* lang.pl */ "Polski",
  /* lang.cs */ "Čeština",
  /* lang.uk */ "Українська",
  /* lang.zh */ "简体中文",
  /* lang.ja */ "日本語",
  /* lang.nb */ "Norsk",
  /* lang.sv */ "Svenska",
  /* lang.fi */ "Suomi",
  /* lang.saved */ "Мову збережено",
  /* check.detail.source_stale_modbus */ "Немає свіжого зразка Modbus; поточний стан невідомий. Історію збережено.",
  /* mb.flow_scale_help */ "Непідтверджене масштабування /100 (зонд/відкат); звірте L/min з дисплеєм. Поза анімацією, ΔT, потужністю й 24h-перевіркою.",
  /* hist.modbus_flow_unverified */ "Непідтверджена шкала Modbus /100 (зонд/відкат); звірте з дисплеєм.",
  /* wf.label */ "Коеф. ефективності",
  /* wf.state.unsupported */ "Не підтримується",
  /* wf.state.collecting */ "Збір",
  /* wf.state.standby */ "Очікування",
  /* wf.verdict.cheaper */ "дешевше за газ",
  /* wf.verdict.similar */ "як газ",
  /* wf.verdict.more_expensive */ "дорожче за газ",
  /* wf.verdict.limited */ "обмежено",
  /* wf.verdict.measured */ "виміряно",
  /* wf.verdict.partial */ "попередньо",
  /* wf.aria.estimate */ (v) => `оцінено ${v}`,
  /* wf.kpi.breakeven */ (be) => `Паритет ${be}`,
  /* wf.kpi.hp_cost */ "Теплонасос",
  /* wf.kpi.gas_cost */ "Газ · 88 %",
  /* wf.kpi.delta */ "Різниця",
  /* wf.kpi.energy */ "Тепло 24 г",
  /* wf.kpi.heat_elec */ (e) => `ел. ${e} кВт·год`,
  /* wf.scope.est */ "оцінка",
  /* wf.scope.comp */ "лише компр.",
  /* wf.scale.label */ "Беззбитковість",
  /* wf.scale.band */ (p) => `±${p} %`,
  /* wf.scale.cheaper */ "Дешевше →",
  /* wf.scale.expensive */ "← Дорожче",
  /* wf.desc.collecting */ (o) => `Перше значення після 2 г · вже ${o}`,
  /* wf.desc.standby */ (o) => `Замало роботи для значення · ${o}`,
  /* wf.desc.unsupported */ "Немає потрібних даних потоку, температури або потужності.",
  /* wf.banner.stale */ "Сигнал джерела застарів — розрахунок призупинено.",
  /* wf.banner.buh_limited */ "Резервний нагрівач поза обліком струму — значення обмежене.",
  /* wf.banner.buh_unpaired */ "Резервний нагрівач активний без датчика на виході — виключено.",
  /* wf.banner.bsh_excluded */ (d) => `ТЕН бака ${d} виключено.`,
  /* wf.banner.ct_unwired */ "Струмові кліщі 0 A — враховано лише компресор.",
  /* wf.ctx.window */ "Період",
  /* wf.ctx.power */ "Облік струму",
  /* wf.ctx.outdoor */ "Зовні",
  /* wf.ctx.outdoor_range */ (avg, min) => `сер. ${avg} °C · мін. ${min} °C`,
  /* wf.ctx.defrost */ "Розморожування",
  /* wf.ctx.buh */ "Резервний ТЕН",
  /* wf.ctx.buh_inc */ (d) => `${d} · враховано`,
  /* wf.ctx.cooling */ "Охолодження",
  /* wf.ctx.excluded */ (d) => `${d} виключено`,
  /* wf.src.x10a_ct */ "Кліщі · вся установка",
  /* wf.src.x10a_inv */ "Інвертор · лише компр.",
  /* wf.foot.base */ "24 г опалення й ГВП · чиста вода · оцінка.",
  /* wf.foot.gas */ "24 г опалення й ГВП · чиста вода · конденсаційний котел 88 %, без абонплати · оцінка.",
  /* wf.routes.title */ "Розподіл",
  /* wf.route.space */ "Опалення",
  /* wf.route.dhw */ "Гаряча вода",
  /* wf.route.defrost */ "Розморожування",
  /* wf.route.idle */ "Простій",
  /* wf.route.idle_unknown */ (d) => `${d} · не виміряно (інв.)`,
  /* wf.route.idle_note */ "Датчик інвертора не вимірює очікування, насос або ТЕН, коли компресор зупинений.",
  /* wf.lift.title */ "Температурний підйом і Карно",
  /* wf.lift.air */ "Повітря",
  /* wf.lift.brine */ "Розсіл",
  /* wf.lift.mean */ "Середній підйом",
  /* wf.lift.carnot_raw */ "Ідеальний Карно (0 K / 0 K)",
  /* wf.lift.carnot_hx */ (s, r) => `Карно ТО (${s} / ${r})`,
  /* wf.lift.ratio */ (cop, pct) => `${cop} · ${pct}%`,
  /* wf.foot.carnot */ "Індекс Карно — фізичний орієнтир температурного підйому, не універсальна оцінка.",
  /* wf.gas.row */ "Порівняння з газом",
  /* wf.gas.title */ "Тарифи на газ",
  /* wf.not_configured */ "Немає тарифів",
  /* wf.gas.detail.elec */ "Електрика",
  /* wf.gas.detail.gas */ "Газ",
  /* wf.gas.detail.breakeven */ "Паритет",
  /* wf.gas.settings_help */ "24 год ТН проти сталого сучасного конденсаційного газового котла (88% Hs, чиста вода 4,186 kJ/(L·K), без абонплати).",
  /* wf.gas.elec_price */ "Ел. / kWh",
  /* wf.gas.gas_price */ "Газ / kWh",
  /* wf.gas.currency */ "Валюта",
  /* wf.gas.preview */ (b) => `Паритет: ${b} (±20%)`,
  /* wf.gas.preview_empty */ "Введіть ціни для паритету.",
  /* wf.gas.hint */ "Сталий сучасний конденсаційний газовий котел (88% Hs) і чиста вода (4,186 kJ/(L·K)), опалення+ГВП, без абонплати. Оновл. 24 год.",
  /* wf.gas.delete */ "Очистити",
  /* wf.gas.deleting */ "Очищення…",
  /* wf.gas.saved */ "Тарифи збережено",
  /* wf.gas.deleted */ "Тарифи очищено",
  /* wf.gas.err_price */ "0,0001–99,9999.",
  /* wf.gas.err_currency */ "Виберіть підтримувану валюту.",
]);
const ukSg2 = "рекомендоване ввімкнення. Енергокерування використовує його для підсилення; режим ГВП, 3WV і витрата окремо показують фактичне нагрівання бака.";
const ukPth = "за припущення чистої води. Датчики й гліколь обмежують точність;";
INSPECT_I18N.uk = inspectValues(
  ["Немає поточного показу:", "компресор зупинено, а зовнішній блок оновлює власні датчики лише під час роботи. Значення попереднього циклу приховано, щоб воно не виглядало як поточне вимірювання.", "Швидкість компресора неможливо прочитати, тому значення зовнішнього блока можуть бути з попереднього циклу."],
  [
    ["Режим роботи", 0, "Режим внутрішнього блока; сам не підтверджує роботу компресора чи витрату."], // status
    ["Зовнішні умови", "Зовнішні умови з ENV III", "Температура, вологість і тиск із датчика ENV III біля ESP32."], // env3
    [(d) => sgInspectIsX10a(d) ? "Запит Smart Grid через X10A" : "Запит Smart Grid через Modbus", "Запит Smart Grid", (d) => sgInspectIsX10a(d)
      ? "Зовнішній запит із фізичних контактів SG-Ready: вільна робота, примусове вимкнення, рекомендоване або примусове ввімкнення. Це команда енергокерування, а не режим опалення/охолодження й не доказ нагрівання бака; мережевий запит може не з’явитися на цих контактах."
      : "Зовнішній запит, прочитаний із HomeHub: вільна робота, примусове вимкнення, рекомендоване або примусове ввімкнення. Це не режим опалення/охолодження й не доказ початку нагрівання бака.", (d) => !d || d.sgMode == null ? "Поточного значення Smart Grid немає."
      : d.sgMode === 2 && d.sgSrc === "X10A" ? `Контакти SG-Ready повідомляють ${ukSg2}`
      : d.sgMode === 2 ? `HomeHub повідомляє ${ukSg2}`
      : d.sgMode === 1 ? "Зовнішнє енергокерування повідомляє «примусово вимкнено»."
      : d.sgMode === 3 ? "Зовнішнє енергокерування повідомляє «примусово ввімкнено»."
      : "Зовнішнього запиту Smart Grid немає; система працює автономно."], // sgrequest
    ["Зовнішній блок", 0, "Вентилятор проводить повітря через теплообмінник, а компресор підвищує тиск і температуру холодоагенту. Схема спрощена; моноблок, ґрунтова й гібридна системи мають іншу будову.", (d) => d.defrost ? "Відтавання — зворотний цикл розтоплює лід і короткочасно забирає тепло з води."
      : compressorRunning(d) ? d.rps != null ? `Працює — компресор ${fmt0(d.rps)} об/с${d.quiet ? ", обмежений тихим режимом" : ""}.` : "Працює — HomeHub підтверджує компресор; швидкість і детальні покази потребують X10A."
      : d.ouHeldOver && d.mbFields && d.mbFields.has("out") ? "Очікування — активного теплообміну немає. X10A не оновлює датчики; зовнішня температура надходить із Modbus без часу джерела, а температура нагнітання лишається «—»."
      : "Очікування — компресор зупинено, активного опалення чи охолодження немає. Неоновлювані значення показано як «—», а не повторено з попереднього циклу."], // ou
    ["Компресор", 0, "Стискає холодоагент. Швидкість в об/с підтверджує роботу, але сама не є тепловою потужністю."], // comp
    ["Зовнішня температура", 0, "Температура біля датчика зовнішнього блока; на неї впливають сонце й монтаж."], // out
    ["Температура зовнішнього теплообмінника (R4T)", "Температура зовнішнього теплообмінника R4T", "Під час опалення теплообмінник може охолонути нижче 0 °C. Температура разом зі станом відтавання описує обмерзання та його усунення."], // ouhx
    ["Високий тиск", 0, "Тиск холодоагенту на стороні високого тиску. Оцінюйте його разом із режимом і температурою нагнітання; це не тиск води."], // hp
    ["Температура нагнітання", 0, "Температура гарячого холодоагенту після компресора. Залежить від навантаження й режиму; під час зупинки старе значення приховується."], // disch
    ["Низький тиск", 0, "Тиск холодоагенту на стороні низького тиску компресора. Не кожен профіль має такий датчик."], // lp
    ["Розширювальний клапан", 0, "Задане положення електронного клапана в імпульсах; число не є відсотком відкриття."], // eev
    ["Температура рідкого холодоагенту (R3T)", "Температура рідкого холодоагенту R3T", "Температура холодоагенту на рідинній стороні внутрішнього теплообмінника; це не температура зворотної води."], // r3t
    ["Пластинчастий теплообмінник", 0, "PHE передає енергію між холодоагентом і водою без змішування. Потужність оцінюється за витратою та R1T/R4T; точне розташування датчиків залежить від моделі.", (d) => !compressorRunning(d, 5) ? "Активного передавання з боку холодоагенту немає — компресор зупинено. Сам насос може переносити залишкове тепло, але це не потужність опалення чи охолодження."
      : d.dtStale ? "Передавання з боку води неможливо обчислити — насос і витрата не підтверджують рух води через PHE."
      : d.pth == null ? "Немає спрямованої оцінки — покази не підтверджують корисного передавання у вибраному режимі."
      : d.pthKind === "cooling" ? `Із води відбирається близько ${fmt1(d.pth)} кВт (${fmt1(d.flow)} л/хв, ΔT ${fmt1(d.dt)} K).`
      : `У воду передається близько ${fmt1(d.pth)} кВт (${fmt1(d.flow)} л/хв, ΔT ${fmt1(d.dt)} K).`], // phe
    ["Вихід води з PHE перед BUH (R1T)", "Вихід води з PHE перед BUH R1T", "Температура води на виході PHE перед BUH. Під час опалення/ГВП зазвичай вища за R4T, під час охолодження — нижча."], // lwt
    ["Вода після BUH (R2T)", "Вода після BUH R2T", "Температура води після BUH; на відміну від R1T може містити електрично додане тепло."], // r2t
    ["Вхід води до PHE (R4T)", "Вхід води до PHE R4T", "Температура води, що повертається до PHE. Оцінюйте разом із R1T, витратою, компресором і режимом."], // rwt
    ["ΔT води на PHE", "Різниця температур води на PHE", "R1T на виході мінус R4T на вході. Обчислюється з двох датчиків; разом із витратою описує теплообмін, але не вимірює температури біля приладів у будинку.", (d) => d.dtStale ? "Немає робочого ΔT — насос і витрата не підтверджують рух води. Різниця датчиків, що охолоджуються, не є робочою точкою."
      : d.dt == null ? null : !compressorRunning(d, 5) ? `${fmt1(d.dt)} K під час роботи лише насоса — вирівнювання залишкового тепла, не потужність.`
      : d.thermalMode === "cool" ? `${fmt1(d.dt)} K. Під час охолодження R1T має бути нижчою за R4T, тому різниця від’ємна.`
      : `${fmt1(d.dt)} K. Додатне значення означає передавання тепла воді.`], // dt
    [(d) => d && d.pthKind === "cooling" ? "Потужність охолодження (оцінка)" : "Теплова потужність (оцінка)", "Оцінена теплова потужність на PHE", (d) => d && d.pthKind === "cooling" ? `Оцінка тепла, відібраного з води: витрата × (R4T−R1T) × 4,186 ${ukPth} значення показується лише за підтвердженого охолодження.` : `Оцінка тепла, переданого воді: витрата × (R1T−R4T) × 4,186 ${ukPth} BUH після R1T не враховано.`, (d) => d.dtStale ? d.bsh === true ? "Передавання на PHE неможливо обчислити без підтвердженої циркуляції. Нагрівач може далі гріти бак, але його тепло оминає датчики PHE, а шина не повідомляє потужність." : "Потужність неможливо обчислити без підтвердженого руху води через PHE. Це відсутня робоча точка, а не нульова потужність."
      : d.pth == null ? null : d.pthKind === "cooling" ? `≈ ${fmt1(d.pth)} кВт охолодження${d.cop != null ? `, EER ${fmt1(d.cop)}` : ""}.` : `≈ ${fmt1(d.pth)} кВт${d.cop != null && !d.copPostBuh ? `, COP ${fmt1(d.cop)}` : ""}.`], // pth
    [(d) => d && d.efficiencyKind === "eer" ? "EER теплового насоса (оцінка)" : d && d.copScope === "plant" ? "COP після BUH (оцінка)" : "COP теплового насоса (оцінка)", "Оцінена ефективність", (d) => d && d.efficiencyKind === "eer" ? "Оцінена потужність охолодження, поділена на оцінене електроспоживання. Результат успадковує припущення про рідину, датчики, напругу й коефіцієнт потужності; це миттєвий, не сезонний EER." : "Оцінена теплова потужність, поділена на споживання з тією самою межею балансу. Для CT тепло може рахуватися після BUH, для струму інвертора — лише для насоса; монтаж CT визначає враховані споживачі. Результат успадковує припущення про рідину, датчики, напругу й коефіцієнт потужності та є миттєвим, а не сезонним.", (d) => d.copBlock === "tank_heater" ? "COP недоступний — нагрівач бака ввімкнено. Його споживання може входити в електричний баланс, але тепло йде прямо в бак і оминає водяні датчики."
      : d.copBlock === "buh_no_r2t" ? "COP недоступний — BUH гріє, але профіль не має датчика після нього; електрична й теплова межі не збігаються."
      : d.copBlock === "mb_scope" ? "COP недоступний. Посібник HomeHub не визначає, які електричні навантаження враховано. Оцінка тепла стосується пластинчастого теплообмінника. Для розрахунку COP потрібно підтвердити, що межі обох вимірювань збігаються."
      : d.copBlock === "no_pel" ? d.pelHeld ? "COP недоступний — струм інвертора при зупиненому компресорі лишився з попереднього циклу." : "COP недоступний — профіль не повідомляє ані CT, ані струм інвертора."
      : d.cop == null ? null : d.efficiencyKind === "eer" ? `${fmt1(d.cop)} кВт охолодження на 1 кВт електрики — ≈ ${fmt1(d.copPth)} кВт за ≈ ${fmt1(d.pel)} кВт споживання.`
      : d.copScope === "plant" ? `${fmt1(d.cop)} кВт тепла після BUH на 1 кВт споживання CT — ≈ ${fmt1(d.copPth)} кВт за ≈ ${fmt1(d.pel)} кВт. Межу визначає монтаж CT.`
      : `${fmt1(d.cop)} кВт тепла на 1 кВт електрики в межах теплового насоса — ≈ ${fmt1(d.copPth)} кВт за ≈ ${fmt1(d.pel)} кВт. BUH поза обома величинами.`], // cop
    ["Резервний нагрівач (BUH)", "Резервний нагрівач BUH", "Електричний нагрівач у водяному контурі для морозу, відтавання або аварійної роботи. Ступінь не є окремим вимірюванням кВт.", (d) => d.buh1 == null && d.buh2 == null ? null : d.buh2 ? "Ступінь 2 — працюють обидва ступені." : d.buh1 ? "Ступінь 1 — працює один ступінь." : "Вимкнено — жоден ступінь BUH не активний."], // buh
    ["Електричний нагрівач бака", 0, "Занурювальний BSH гріє бак без компресора й циркуляції води. X10A повідомляє лише стан, не потужність.", () => { const on = x10aDown() ? null : vOn(/^bsh$/i); return on == null ? null : on ? "Електричний нагрівач бака активний." : "Вимкнено — бак не використовує занурювальний нагрівач."; }], // bsh
    ["Триходовий клапан", 0, "Вибирає шлях до бака або будинку. Це повідомлена команда, не механічне підтвердження положення чи потоку.", (d) => d.valveDhw == null ? null : d.valveDhw ? "Вибрано шлях до бака; саме повідомлення не підтверджує потік чи нагрівання." : "Вибрано шлях до будинку; саме повідомлення не підтверджує циркуляцію."], // valve
    ["Вихід двоходового клапана", 0, "Двійковий вихід X10A; не є механічним підтвердженням положення чи доказом опалення/охолодження.", (d) => d.valve2On == null ? null : d.valve2On ? "X10A повідомляє вихід 2WV УВІМК.; режим і роботу контуру перевіряйте окремо." : "X10A повідомляє вихід 2WV ВИМК.; це саме по собі не означає охолодження й не суперечить опаленню під час простою."], // valve2
    ["Бак ГВП / теплоакумулятор", "Бак ГВП або теплоакумулятор", "Бак описують R5T, задана температура і шлях 3WV; температура сама не підтверджує нагрівання."], // tank
    [(d) => activeSpaceKind(d) === "cool" ? "Контур охолодження" : activeSpaceKind(d) === "heat" ? "Контур опалення" : "Контур дому", "Контур дому", "Радіатори, тепла підлога або фанкойли. R1T/R4T вимірюються всередині насоса й не підтверджують температуру після польових труб.", (d) => d.valveDhw === true ? "Шлях до контуру дому не вибрано; фактичний потік до бака окремо показують насос і витрата."
      : waterMoving(d) ? d.thermalMode === "cool" && !compressorRunning(d, 5) && d.pthRaw != null && d.pthRaw > 0 ? `Залишково тепла вода прямує до дому. R1T ${degC(d.lwt)}; після приладів датчика немає. Це не активне охолодження.` : `Вода прямує до контуру ${activeSpaceKind(d) === "cool" ? "охолодження" : activeSpaceKind(d) === "heat" ? "опалення" : "дому"}. R1T ${degC(d.lwt)}; після приладів датчика немає.` : "Насос і витрата не підтверджують циркуляцію контуром дому."], // heat
    ["Робота опалення/охолодження дому", "Робота опалення або охолодження дому", "Стан звичайної роботи контуру дому. Це не запит термостата й сам по собі не підтверджує компресор."], // spaceh
    ["Кімнатна температура", 0, "Температура опорної зони; порівнюйте із заданою температурою та режимом."], // room
    ["Циркуляційний насос", "Циркуляційний насос", "Інверсний сигнал X10A (0 = макс, 100 = стоп, [0, 100] → 100–0 %) не вимірює RPM і не доводить обертання, напір чи витрату; читайте УВІМК./ВИМК. і витрату окремо.", (d) => pumpNowText(d, [(n) => `Команда насоса ${n} %.`, "Насос повідомляє УВІМК.", "Насос повідомляє зупинку (ВИМК.).", "Стан УВІМК./ВИМК. насоса невідомий.", (n) => `Виміряна витрата ${n} л/хв.`, "Немає вимірювання витрати.", "Повідомлене ВИМК. суперечить витраті; можливі зовнішня циркуляція, вибіг чи застарілий сигнал.", "Циркуляцію не підтверджено."])], // pump
    [(d) => pelMeasured(d) ? "Електрична потужність (HomeHub)" : "Електрична потужність (оцінка)", "Електрична потужність", (d) => pelMeasured(d) ? "Споживана потужність із регістра HomeHub 51. Документація не підтверджує калібрування, точку вимірювання чи врахування всіх нагрівачів; це не сертифікований лічильник системи." : "Оцінка для COP/EER: сума фаз CT × припущені 230 В. Напруга й коефіцієнт потужності невідомі; струм інвертора охоплює лише компресор, а межу CT визначає монтаж.", (d) => d.pelHeld ? "Компресор зупинено, тому струм інвертора лишився з попереднього циклу; споживання й ефективність указати не можна."
      : d.pel == null ? "Профіль не має поточного вимірювання струму, тому COP/EER визначити не можна."
      : d.pelSrc === "MB" ? "Значення з регістра HomeHub 51; точна межа вимірювання не задокументована."
      : d.pelSrc === "CT" ? "Оцінка з CT; ураховані споживачі залежать від монтажу." : "Зі струму інвертора — лише компресор."], // pel
    ["Відтавання", 0, "Зворотний цикл розтоплює лід на зовнішньому теплообміннику; опалення короткочасно переривається.", (d) => d.defrost == null ? null : d.defrost ? "Відтавання активне." : "Вимкнено — відтавання не активне."], // defrost
    ["Тихий режим", 0, "Зменшує шум, зазвичай обмежуючи вентилятор або компресор, і може знизити доступну потужність.", (d) => d.quiet == null ? null : d.quiet ? "Тихий режим активний." : "Вимкнено — тихий режим не активний."], // quiet
    ["Газова лінія", 0, "Лінія холодоагенту між блоками split. Під час опалення нею гарячий газ під високим тиском іде до PHE; під час охолодження напрям змінюється. Моноблок її не має.", (d) => compressorRunning(d) ? d.rps != null ? `Потік — ${fmt1(d.circP)} бар за ${fmt0(d.disch)} °C.` : "Потік — HomeHub підтверджує компресор; тиск і температура потребують X10A." : "Активної циркуляції холодоагенту немає — компресор зупинено; вирівнювання тисків залежить від контуру й часу зупинки."], // rhot
    ["Рідинна лінія", 0, "Лінія рідкого холодоагенту між блоками split. Під час опалення він повертається до розширювального клапана зовнішнього блока; під час охолодження напрям змінюється. Моноблок її не має.", (d) => compressorRunning(d) ? d.rps != null ? `Потік — розширювальний клапан ${fmt0(d.eev)} імпульсів.` : "Потік — HomeHub підтверджує компресор; положення клапана потребує X10A." : "Зупинено — компресор вимкнено."], // rcold
    ["Вихідна труба PHE", 0, "Вода з R1T проходить BUH і насос; 3WV спрямовує її до дому або бака. Під час охолодження це холодна сторона; датчик після BUH може враховувати електричне тепло.", (d) => waterMoving(d) ? `R1T перед BUH ${degC(d.lwt)} за ${fmt1(d.flow)} л/хв${d.buh1 || d.buh2 ? "; далі активний BUH" : ""}.` : "Насос і витрата не підтверджують циркуляцію в трубі."], // wsup
    ["Контур бака", 0, "Гідравлічна гілка нагрівання ГВП або теплоакумулятора. Точний теплообмінник залежить від конструкції; схема показує функцію, не будову моделі.", (d) => d.valveDhw === true ? waterMoving(d) ? `Вибрано бак, ${fmt1(d.flow)} л/хв; PHE ${degC(d.lwt)}, бак ${degC(d.tank)}.` : "Вибрано бак, але циркуляція не підтверджує активного нагрівання." : "Шлях до бака не вибрано; контролер повідомляє контур дому."], // wtank
    [(d) => activeSpaceKind(d) === "cool" ? "Гілка охолодження" : activeSpaceKind(d) === "heat" ? "Гілка опалення" : "Гілка дому", "Гілка дому", "Гілка до радіаторів, теплої підлоги чи фанкойлів. R1T/R4T вимірюють усередині насоса, не на цій гілці; ΔT також містить вплив труб.", (d) => d.valveDhw === true ? "Гілку дому не вибрано; контролер повідомляє бак." : waterMoving(d) ? d.thermalMode === "cool" && !compressorRunning(d, 5) && d.pthRaw != null && d.pthRaw > 0 ? `Циркуляція залишкового тепла ${fmt1(d.flow)} л/хв; активного охолодження немає. R1T ${degC(d.lwt)}, R4T ${degC(d.ret)}.` : `Циркуляція до дому ${fmt1(d.flow)} л/хв. R1T ${degC(d.lwt)}, R4T ${degC(d.ret)}.` : "Циркуляцію гілкою дому не підтверджено."], // wheat
    ["Зворотна труба до PHE", 0, "Спільне повернення до R4T після злиття гілок бака й дому. Під час опалення зазвичай холодніше за R1T, під час охолодження тепліше; R4T не біля приладів.", (d) => waterMoving(d) ? `Повернення ${degC(d.ret)}, ${fmt1(d.flow)} л/хв, ${fmt1(d.wp)} бар.` : "Циркуляцію у зворотній трубі не підтверджено."], // wret
    ["Витрата води", 0, "Витрата у спільному контурі; потрібний мінімум залежить від моделі та режиму."], // flow
    ["Стан реле потоку", 0, "Двійковий стан X10A; не вимірює л/хв і не підтверджує мінімум моделі.", (d) => d.flowSwitch == null ? null : d.flowSwitch ? `X10A УВІМК.; порівняйте з насосом і ${fmt1(d.flow)} л/хв.` : `X10A ВИМК.; за роботи насоса порівняйте ${fmt1(d.flow)} л/хв і помилку 7H/C0.`], // flow_switch
    ["Тиск води", 0], // wp
  ],
);

HOMEHUB_LABEL_I18N.uk = homeHubValues([
  "Задана подача опалення головної зони", // 1
  "Задана подача охолодження головної зони", // 2
  "Режим опалення/охолодження", // 3
  "Опалення/охолодження дому дозволено", // 4
  "Задане опалення головної зони", // 6
  "Задане охолодження головної зони", // 7
  "Тихий режим", // 9
  "Задана температура догрівання ГВП", // 10
  "Догрівання ГВП дозволено", // 12
  "Прискорений режим ГВП", // 13
  "Діагностичний стан блока", // 21
  "Код помилки блока", // 22
  "Підкод помилки блока", // 23
  "Циркуляційний насос активний", // 30
  "Компресор активний", // 31
  "Нагрівач бака активний", // 32
  "Знезараження бака активне", // 33
  "Розморожування або перезапуск", // 35
  "Гарячий старт", // 36
  "Положення триходового клапана", // 37
  "Поточний режим опалення/охолодження", // 38
  "Температура виходу PHE", // 40
  "Температура подачі після BUH", // 41
  "Температура зворотної води", // 42
  "Температура бака ГВП", // 43
  "Зовнішня температура", // 44
  "Температура рідкого холодоагенту", // 45
  "Витрата води", // 49
  "Кімнатна температура головної зони", // 50
  "Електрична потужність", // 51
  "Робота ГВП", // 52
  "Робота опалення/охолодження дому", // 53
  "Корекція подачі головної зони опалення", // 54
  "Корекція подачі головної зони охолодження", // 55
  "Режим Smart Grid", // 56
  "Межа потужності буферизації", // 57
  "Загальна межа потужності", // 58
]);

DESCRIPTION_I18N.uk = descriptionValues([
  ["Ціль бака ГВП; вища дорожча, знезараження — за інструкцією."], // 000 dhw setpoint
  ["Температура другого датчика бака ГВП, наприклад нижнього."], // 001 second dhw
  ["Температура бака R5T; під час нагріву має зростати."], // 002 tank
  ["Ручний нагрів бака; може вмикати нагрівач і збільшує витрати."], // 003 powerful
  ["Попередній нагрів X10A; знезараження підтверджує окремий HomeHub 33."], // 004 preheat
  ["HomeHub 33: знезараження; 5-хвилинна історія може пропустити імпульс."], // 005 disinfection
  ["Термостатний біт блока; ON без частоти компресора не доводить роботу."], // 006 thermostat
  ["Біт тихого керування; рівень і причина не підтверджені."], // 007 low noise
  ["Сонячний гідравлічний вхід; функція й полярність не підтверджені."], // 008 solar
  ["Фаза перезапуску/запуску, не тепло; короткий ON можливий."], // 009 startup
  ["Фаза повернення мастила до компресора; короткий ON може бути нормальним."], // 010 oil return
  ["Фаза вирівнювання тиску, не вимір тиску й не положення клапана."], // 011 equalize
  ["Недокументований біт запиту; тлумачте лише разом із режимом і компресором."], // 012 demand
  ["Команда 4-ходового клапана, не підтвердження механічної позиції."], // 013 4wv
  ["Команда підігрівача картера, не вимір струму чи температури."], // 014 crankcase
  ["Недокументований біт Y2S/Y3S; рух клапана й полярність не підтверджені."], // 015 solenoids
  ["Підкод без перевіреної таблиці; нуль не виключає головну помилку."], // 016 detail code
  ["Логічний стан відсічного клапана підлоги, не позиція й не витрата."], // 017 floor valve
  ["ON означає «система вимкнена», але захисні насос/нагрів ще можливі."], // 018 system off
  ["Термостат другої зони тепло/холод, не температура й не компресор."], // 019 add rt
  ["Запит термостата головної зони, не підтвердження фактичної подачі."], // 020 main rt
  ["Один із 4 бітів ліміту; кодування не з’ясоване, рівень не виводьте."], // 021 limit bits
  ["Команда/стан нагрівача PHE; сам біт не доводить струм."], // 022 phe heater
  ["Дозвіл догрівання ГВП у регістрі 12; ON = дозволено, OFF = заборонено, не доводить активний нагрів."],
  ["Запит швидкого режиму/бустера ГВП у регістрі 13; ON = запрошено чи активно, OFF = звичайна робота."],
  ["Підігрів повертає бак до цілі після порога; ON під час циклу."], // 023 reheat
  ["Планова ціль бака: комфортна вища, економна нижча."], // 024 storage
  ["Запит ГВП до котла гібридної системи; реакція залежить від конфігурації."], // 025 boiler dhw
  ["3WV обирає бак або приміщення; позиція не доводить витрату."], // 026 3wv
  ["2WV: історично ON=тепло/OFF=холод; це не режим, напруга чи позиція."], // 027 2wv
  ["Відкриття змішувального клапана другої зони для утримання її цілі."], // 028 mix
  ["Цільова подача тепла/холоду; порівнюйте з активним режимом."], // 029 lwt set
  ["Температура змішаної подачі після клапана другої зони."], // 030 mixed
  ["R2T після BUH може містити його нагрів; це не температура випромінювачів."], // 031 after buh
  ["R1T виходу PHE перед BUH; оцінюйте з R4T, витратою й режимом."], // 032 before buh
  ["R4T повернення; R1T−R4T є ΔT PHE, правила 5 K немає."], // 033 return
  ["Витрата контуру; мінімум залежить від моделі/режиму, низька може дати 7H."], // 034 flow
  ["Тиск води в закритому гідравлічному контурі.","Допустимий діапазон тиску залежить від моделі, висоти встановлення та розширювального бака. За тиску 1,0 бар або нижче звіртеся з інструкцією до конкретного пристрою."], // 035 pressure
  ["Інверсна команда X10A: 0 = макс, 100 = стоп ([0, 100] → 100–0 %). Не вимірює RPM і не доводить обертання, напір чи витрату; читайте УВІМК./ВИМК. і витрату окремо."], // 036 pump signal
  ["Стан циркуляційного насоса; ON без витрати не доводить теплообмін."], // 037 pump op
  ["Стан сонячного насоса; нічого не каже про компресор."], // 038 solar pump
  ["Швидкість насоса; шкала залежить від моделі, фактичний рух показує витрата."], // 039 pump speed
  ["Реле потоку: ON не є л/хв і не доводить мінімум; звіряйте витрату та 7H/C0."], // 040 flow switch
  ["Водяний режим: стоп/тепло/холод/ГВП; сам режим не доводить роботу компресора."], // 041 iu mode
  ["Запит Smart Grid із 4 станів; це енергокоманда, не режим тепло/холод."], // 042 sg
  ["Поточне тепло/охолодження; без стану роботи нічого не доводить."], // 043 current mode
  ["Налаштування HomeHub Авто/тепло/холод, не поточний стан блока."], // 044 mb mode
  ["Стан зовнішнього блока; режим може лишатися при зупиненому компресорі."], // 045 operation
  ["Регістр 35 HomeHub об’єднує стани розморожування й перезапуску компресора.", "Під час усталеної роботи сигнал вимкнений. Увімкнений сигнал означає розморожування або підготовку до перезапуску."],
  ["Прапорець гарячого старту в регістрі 36; OFF = усталена робота, ON = короткий прогрів теплообмінника."],
  ["Розморожування видаляє іній із зовнішнього теплообмінника.", "Розморожування нормальне в холодну вологу погоду. Сам сигнал без даних про вологість не дає оцінити частоту циклів."], // 046 defrost
  ["Клас норма/помилка/попередження/застереження; якщо не норма, перевірте код."], // 047 error type
  ["Пояснення поточного коду несправності."], // 048 fault code
  ["Аварійний режим після збою; тепло може дати BUH або котел."], // 049 emergency
  ["Релейний вихід тривоги: ON сигналізує зовнішній системі про збій."], // 050 alarm
  ["Ціль кімнатної температури, не запит ON/OFF; пуск залежить і від виміру."], // 051 room set mb
  ["Запит thermo ON, не доказ компресора; звіряйте режим і насос."], // 052 thermostat generic
  ["Електричний вихід Space H Operation, не доказ компресора чи тепла."], // 053 space output
  ["Робота приміщення, не термостат; в охолодженні можлива ON з компресором OFF."], // 054 space op
  ["Задана кімнатна температура зони, якою керує датчик блока."], // 055 rt set
  ["Кімнатна температура датчика; монтаж і метод керування впливають."], // 056 rt temp
  ["Захист нагнітання: Drop=ON/OFF, Retry=0…7; лише приріст доводить подію."], // 057 retry discharge
  ["Захист струму: Drop=ON/OFF, Retry=0…7; приріст не визначає причину."], // 058 retry current
  ["Захист високого тиску: Drop=ON/OFF, Retry=0…7; приріст не визначає причину."], // 059 retry hp
  ["Захист низького тиску: Drop=ON/OFF, Retry=0…7; приріст не визначає причину."], // 060 retry lp
  ["Захист радіатора інвертора: Drop=ON/OFF, Retry=0…7; лише приріст між безперервно порівнюваними відліками доводить подію, не абсолютне значення."], // 061 retry fin
  ["Невизначений біт обмеження; ON не є діагнозом причини."], // 062 other drop
  ["Температура води на вході або виході пластинчастого теплообмінника."], // 063 water hx
  ["Температура зовнішнього теплообмінника; <0 °C без вологості не доводить лід."], // 064 ou hx
  ["Температура біля блока; сонце й потік повітря пояснюють різницю."], // 065 outdoor
  ["Гарячий газ після компресора; залежить від тиску, швидкості, режиму й навантаження. Одне значення чи діапазон іншої серії не доводить збій або нестачу холодоагенту."], // 066 discharge
  ["Температура холодного газу низького тиску на вході компресора."], // 067 suction
  ["Температура холодоагенту в рідинній лінії між теплообмінниками."], // 068 liquid
  ["Температура холодоагенту біля випарника, що поглинає тепло."], // 069 evap
  ["Температура лінії впорскування для керування й захисту компресора."], // 070 injection
  ["Температура двофазної суміші; внутрішній сигнал, не ціль."], // 071 two phase
  ["Датчик відтавання змійовика; місце й алгоритм залежать від моделі. Одна точка не доводить лід на всій площі або завершення відтавання."], // 072 deicer
  ["Температура насичення з тиску, не датчик і не bar; роль залежить від режиму."], // 073 sat
  ["Високий/низький тиск: оцінюйте стабільний тренд того самого режиму/моделі; запуск, повернення оливи й відтавання його змінюють. Загальної норми немає."], // 074 pressure ref
  ["Швидкість компресора, rps; 0=стоп, діапазон моделі, не прямий вимір тепла."], // 075 speed
  ["Команда EEV у кроках без механічного зворотного зв’язку; не % і не витрата. Сама не доводить рух, заклинювання чи нестачу холодоагенту."], // 076 eev
  ["Температура силової електроніки двигуна зовнішнього вентилятора."], // 077 fan fin
  ["Швидкість вентилятора; 0 у простої та частині відтавання."], // 078 fan
  ["Внутрішня ціль для моделі/режиму; порівнюйте з відповідною температурою насичення з тиску. Різниця не діагностує причину чи заправку."], // 079 target evap
  ["Внутрішня ціль температури нагнітання/порту для захисту компресора."], // 080 target discharge
  ["Цільова ΔT моделі/режиму: можлива 8 чи 10 K, правила 5 K немає."], // 081 target dt
  ["Тип заправленого холодоагенту; визначає криву тиск↔температура."], // 082 refrigerant
  ["Температура порту компресора для внутрішнього захисту."], // 083 port
  ["Тиск у холодильному контурі зовнішнього блока."], // 084 pressure fallback
  ["Струм CT; оцінка ×230 V залежить від проводки, без cos φ, не лічильник."], // 085 ct
  ["Струм інвертора компресора — непрямий показник його навантаження."], // 086 inv current
  ["Температура радіатора електроніки; надмірна викликає обмеження."], // 087 fin
  ["Ступінь BUH; 0=OFF, вищий можливий для морозу, відтавання, ГВП чи аварії."], // 088 buh cap
  ["Ступінь BUH; ON можливий для морозу, відтавання, ГВП, знезараження чи аварії."], // 089 buh step
  ["HomeHub 32: ON/OFF BSH, не потужність; HomeHub 51 — окремий показ «Тепловий насос», точна межа вимірювання не підтверджена."], // 090 booster
  ["BSH у баку може працювати без компресора; X10A дає лише ON/OFF, не потужність."], // 091 bsh
  ["Теплозахист: перегрів, розрив або відсутній нагрівач."], // 092 protector
  ["Захист труб залежить від моделі й живлення; при знеструмленні не гарантований."], // 093 pipe freeze
  ["Біт захисту від морозу; без даних моделі не визначає засіб і ділянку."], // 094 freeze
  ["Сольовий контур геотермальної моделі; межі залежать від проєкту."], // 095 brine
  ["Джерело гібридної системи: помпа/разом/котел; це вибір, не вимір тепла."], // 096 hybrid mode
  ["Ціль гібридної подачі, не вимір; звіряйте з активним джерелом."], // 097 hybrid target
  ["Бівалентна робота з другим джерелом; ON не доводить горіння котла."], // 098 bivalent
  ["Запит до котла, який не доводить роботу пальника чи подане тепло."], // 099 boiler demand
  ["Ціль води котла, не вимір; зіставляйте із запитом і фактичною температурою."], // 100 boiler target
  ["BE_COP — недокументований поріг помпа/котел, не поточний COP."], // 101 be cop
  ["Тарифний/Smart Grid/сонячний контакт; дія залежить від конфігурації."], // 102 smart input
  ["Номінальний клас потужності блока, не поточне вироблення."], // 103 capacity
  ["Тихий режим знижує шум і, за Daikin, доступну тепло-/холодопродуктивність."], // 104 silent
  ["Стан HomeHub: норма/збій/попередження; причину дають код і підкод."], // 105 abnormality
  ["Пояснення поточного коду несправності."], // 106 abnormality code
  ["Підкод уточнює код Daikin; самостійно не є станом."], // 107 subcode
  ["HomeHub: компресор ON/OFF без швидкості; звіряйте з витратою."], // 108 compressor
  ["ГВП: робота=ON, очікування/буферизація=OFF; ON не називає причину."], // 109 dhw op
  ["Приміщення: робота=ON; режим і клапан уточнюють тепло/холод та шлях."], // 110 space op mb
  ["Вихід PHE перед BUH; за циркуляції вищий у теплі, нижчий у холоді."], // 111 lwt phe
  ["Подача після BUH; приріст проти PHE підтверджуйте станом BUH."], // 112 lwt buh
  ["Температура бака ГВП; під час активного нагріву має зростати."], // 113 dhw temp
  ["Температура рідинної лінії; залежить від режиму, один показ не є діагнозом."], // 114 liquid mb
  ["Кімнатна температура з пульта; врахуйте його місце монтажу."], // 115 remote room
  ["Потужність HomeHub; без станів нагрівачів не приписуйте все компресору."], // 116 power
  ["Ціль подачі опалення HomeHub; лише читання, фіксована або погодна."], // 117 heat sp
  ["Ціль подачі охолодження HomeHub; лише читання й лише за підтримки холоду."], // 118 cool sp
  ["Дозвіл контуру: ON=дозволено, OFF блокує нормальну роботу."], // 119 enable
  ["Тихий режим знижує шум і доступну продуктивність; ON може йти від розкладу."], // 120 quiet mb
  ["Ціль підігріву ГВП, не поріг старту; старт залежить і від гістерезису."], // 121 reheat sp
  ["Корекція цілі опалення −10…+10 K; ненульова не доводить активну роботу."], // 122 offset
  ["Корекція цілі охолодження −10…+10 K; ненульова не доводить активне охолодження."],
  ["Ліміт рекомендованого ON/буферизації; діє менший із ним та загальним, не вимір."], // 123 rec limit
  ["Загальний ліміт HomeHub, також у вільному режимі; це стеля, не споживання."], // 124 general limit
]);

MODEL_DESCRIPTION_I18N.uk = modelDescriptionValues([
  ["Показує коди помилок і попереджень, про які повідомляє тепловий насос; короткі описи є загальними підказками Daikin, а зникнення коду не доводить усунення причини."], // health_fault
  ["Найбільше прийняте погодинне падіння температури на датчику бака R5T.", "Вікна ≥0,8 K/h виділяються на графіку бака. R5T — це одна точка в стратифікованому баку, а не виміряна енергія бака. Ознаки внутрішнього насоса й спаду, схожого на водорозбір, вказують на можливі причини, не доводячи жодної й не виключаючи інших втрат."], // health_dhw_loss
  ["Через пропуски вимірювань деякі запуски можуть залишитися неврахованими.", "Фіксованої норми кількості запусків немає. За достатньої кількості даних ця перевірка вважає середню тривалість завершених циклів опалення від 10 хвилин достатньою."], // health_cycling
  ["Розморожування", "≥3 пов’язані, >15% часу роботи компресора з читабельними станами компресора й розморожування. Правило проєкту, не Daikin; немає вологості й температури всього теплообмінника."], // health_defrost
  ["24-годинний графік тиску води в замкнутому гідроконтурі (X10A, 5-хвилинні мінімуми).", "Орієнтир графіка: >1,0 bar норма, ≤1,0 bar низький, ≤0,5 bar критичний (діагноз від 60 s безперервно). Допустимий тиск заповнення й роботи визначається точною інструкцією моделі та висотою системи; саме показання не доводить витоку чи несправності."], // health_pressure
  ["Найменша витрата після 60 s безперервної роботи внутрішнього насоса; окремо: зважена за вибірками статистика різниці температур води, витрати й команди насоса після 600 s розгону опалення.", "Не номінальна витрата й не доказ часткового навантаження. Охоплює спільний водяний теплообмінник. Команда насоса не вимірює обертів чи напору. Фільтр проєкту 600 s (прогалини ≤15 s) не доводить усталеного режиму, порівняння з ціллю чи гідравлічної причини."], // health_flow
  ["Час ON BUH/BSH", "не енергія й не доказ зайвого нагрівання."], // health_heater
  ["Експериментальні внутрішні лічильники Daikin (0–7), що порівнюються в послідовних вимірах, зокрема під час зупинки й на межах стану компресора. Daikin не документує пороги та скидання; прогалини й скидання ігноруються. Сталість не виключає обмеження, а приріст не доводить несправність чи причину."], // health_retries
  ["RAM 24 h: стабільна, спади минають; тривале падіння: можливий витік; сумісний перезапуск із живленням: RAM-графік можливий; інакше лише датовані сумісні 5 хв з flash-журналу після звірки часу; крок 5 хв іноді приховує короткі перерви. Відкриті/недавні незаписані можуть зникнути."], // free_heap
  ["Найбільший блок RAM для TLS/OTA; падіння при сталій RAM означає фрагментацію й ризик відмови."], // max_alloc
  ["Номінальний клас потужності зовнішнього блока з його ID-сторінки, не поточна віддача."], // capacity
  ["Клас ВНУТРІШНЬОГО блока, бо зовнішній не дав свій; це не клас зовнішнього чи всієї системи."], // capacity_iu
  ["Навіть за наявної номінальної потужності кандидати, що лишилися, можуть декодувати окремі значення по-різному; точну модель визначають звірянням ID зовнішнього блока з шильдиком."], // candidates
  ["Регістри однакові, але зовнішній клас невідомий; декодування не цілком певне, звірте ID і шильдик."], // candidates_nocap
  ["Сирі ID-байти зовнішнього блока без публічної таблиці назв; звірте посимвольно з шильдиком."], // oueeprom
]);

FAULT_CODE_I18N.uk = faultCodeValues([
  "Проблема з потоком води", // 7H
  "Несправність датчика температури зворотної води", // 80
  "Несправність датчика температури подавальної води", // 81
  "Спрацював захист теплообмінника від замерзання", // 89
  "Аномальне зростання температури на виході ГВП", // 8F
  "Аномальне зростання температури подавальної води", // 8H
  "Збій визначення переходу через нуль", // A1
  "Проблема обмеження високого тиску або захисту від замерзання", // A5
  "Додатковий нагрівач перегрівся або не підключений", // AA
  "Нагрівач бака перегрівся", // AC
  "Антилегіонельну дезінфекцію бака не завершено", // AH
  "Перевищено час нагрівання ГВП", // AJ
  "Несправність датчика потоку", // C0
  "Несправність датчика температури теплообмінника", // C4
  "Несправність датчика теплообмінника", // C5
  "Несправність датчика кімнатної температури", // CJ
  "Несправна плата зовнішнього блока", // E1
  "Збій виявлення струму витоку", // E2
  "Спрацював вимикач високого тиску зовнішнього блока", // E3
  "Несправність тиску всмоктування", // E4
  "Перегрів двигуна інверторного компресора зовнішнього блока", // E5
  "Компресор зовнішнього блока не запускається", // E6
  "Несправність двигуна вентилятора зовнішнього блока", // E7
  "Перенапруга на вході зовнішнього блока", // E8
  "Несправність електронного розширювального клапана", // E9
  "Проблема перемикання охолодження/опалення зовнішнього блока", // EA
  "Аномальне зростання температури бака", // EC
  "Помилка температури нагнітальної труби зовнішнього блока", // F3
  "Аномально високий тиск зовнішнього блока під час охолодження", // F6
  "Аномально високий тиск; спрацював вимикач високого тиску", // FA
  "Несправність датчика напруги або струму зовнішнього блока", // H0
  "Несправність зовнішнього датчика температури", // H1
  "Несправність вимикача високого тиску зовнішнього блока", // H3
  "Несправність захисту компресора від перевантаження", // H5
  "Несправність датчика положення зовнішнього блока", // H6
  "Несправність системи CT вхідного струму зовнішнього компресора", // H8
  "Несправність датчика зовнішнього повітря зовнішнього блока", // H9
  "Несправність датчика температури бака", // HC
  "Несправність датчика тиску води", // HJ
  "Несправність датчика нагнітальної труби зовнішнього блока", // J3
  "Несправність датчика теплообмінника зовнішнього блока", // J6
  "Несправність датчика високого тиску зовнішнього блока", // JA
  "Несправність плати інвертора", // L1
  "Аномальне зростання температури в блоці керування зовнішнього блока", // L3
  "Аномальне зростання температури радіатора інвертора зовнішнього блока", // L4
  "Виявлено перевищення струму DC в інверторі зовнішнього блока", // L5
  "Спрацював тепловий захист плати інвертора", // L8
  "Спрацював захист від блокування компресора", // L9
  "Несправність системи зв’язку зовнішнього блока", // LC
  "Несиметрія або зникнення фази живлення", // P1
  "Виявлено аномальну напругу DC", // P3
  "Несправність датчика температури радіатора зовнішнього блока", // P4
  "Невідповідне налаштування потужності", // PJ
  "Нестача холодоагенту в зовнішньому блоці", // U0
  "Зворотна послідовність або зникнення фази", // U1
  "Несправність мережевої напруги зовнішнього блока", // U2
  "Сушіння стяжки теплої підлоги завершено неправильно", // U3
  "Проблема зв’язку між внутрішнім і зовнішнім блоками", // U4
  "Проблема зв’язку з інтерфейсом користувача", // U5
  "Збій передавання між головним CPU та CPU інвертора зовнішнього блока", // U7
  "Проблема зв’язку з LAN-адаптером, кімнатним термостатом або USB", // U8
  "Неправильне поєднання або несумісність блоків", // UA
  "Виявлено переплутані труби або несправну проводку зв’язку", // UF
], "Код несправності зараз не передається.", "Для цього коду немає короткого опису.", "Показник коду несправності зараз недоступний.");

MB_DELTA_I18N.uk = mbDeltaValues([
  "коли компресор зупинено, X10A зберігає значення останньої роботи; регістр HomeHub далі опитується, але не має часу вимірювання", // outdoor_air
  "обидва значення надходять від різних кімнатних регуляторів", // room_temp
]);
