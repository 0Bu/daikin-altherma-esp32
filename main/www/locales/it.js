// translation-source: 6c249b22ab9175c749f848257685e2be48828589713d65af04ea661c52a5cc37
const itAria = (x) => (l, d) => `${l} — cronologia ${x}. ${d}. I tasti freccia leggono i singoli campioni.`;
const itMb = (a, p = "al") => (r) => `${a}${r ? ` ${p} registro ${r}` : ""}.`;
I18N.it = localeValues([
  /* sys.nodata */ "Nessun dato",
  /* sys.unreachable */ "Non raggiungibile",
  /* sys.mb_only */ "X10A non in linea — letture da Modbus",
  /* mode.stop */ "Arresto",
  /* mode.heat */ "Riscaldamento",
  /* mode.cool */ "Raffrescamento",
  /* mode.space */ "Climatizzazione",
  /* mode.dhw */ "Acqua calda",
  /* mode.heat_dhw */ "Riscaldamento + acqua calda",
  /* mode.cool_dhw */ "Raffrescamento + acqua calda",
  /* mode.space_dhw */ "Climatizzazione + acqua calda",
  /* sys.unreachable_sub */ "Impossibile raggiungere il dispositivo — nuovo tentativo…",
  /* sys.waiting */ "In attesa della pompa di calore…",
  /* sys.operating */ "In funzione",
  /* sys.standby */ "Standby — non in funzione",
  /* sys.defrosting */ "Sbrinamento",
  /* sys.circulating */ "Circolazione — compressore spento",
  /* sys.cool_mode */ "Modalità raffrescamento",
  /* sys.residual_circulating */ "Circolazione del calore residuo — nessuna resa frigorifera",
  /* sys.bsh_active */ "Riscaldatore elettrico del serbatoio attivo",
  /* sys.disinfecting */ "Disinfezione serbatoio attiva",
  /* sys.online */ "In linea",
  /* sys.fault */ "Guasto",
  /* sys.warning */ "Avviso",
  /* sys.fault_line */ (c) => "Guasto · " + c + " — controllare il codice di guasto Daikin.",
  /* sys.warning_line */ (c) => "Avviso · " + c + " — controllare la pompa di calore.",
  /* sys.polled */ (s) => `Interrogato ${s} s fa`,
  /* config.unreadable_title */ "Impostazioni dei servizi illeggibili",
  /* config.unreadable_meta */ "Questa versione non ha potuto leggere le impostazioni dei servizi salvate. Usa impostazioni di ripiego e non ha sostituito la copia conservata. Un firmware compatibile più recente potrebbe ripristinarla. Salvare correttamente le impostazioni dei servizi la sostituisce; salvare solo i pin X10A o il protocollo no.",
  /* recovery.title */ "Modalità di ripristino",
  /* recovery.meta_heap */ "Il dispositivo ha esaurito ripetutamente la memoria e si è riavviato. Ora funziona con il collegamento alla pompa di calore e MQTT disattivati, così l'interfaccia web resta raggiungibile. La configurazione è molto probabilmente corretta — installare una versione firmware più recente in Impostazioni. Spegnendo e riaccendendo viene ritentato l'avvio completo.",
  /* recovery.meta */ "Il dispositivo si è riavviato ripetutamente ed è entrato in modalità di ripristino. La comunicazione con la pompa di calore e MQTT è in pausa. Controllare la configurazione — in particolare i pin RX/TX nella scheda Protocollo delle Impostazioni — quindi riavviare il dispositivo.",
  /* rollback.title */ "Modifica WiFi non riuscita — configurazione precedente ripristinata",
  /* rollback.meta */ (back) => `Il dispositivo non è riuscito a connettersi con le nuove impostazioni WiFi. Ha ripristinato la rete precedente${back} e si è riavviato. Controllare il nome della rete e la password in Impostazioni → Connessioni, quindi riprovare.`,
  /* crash.title_fault */ "Dispositivo riavviato dopo un errore",
  /* crash.title_orphan */ "Rapporto di arresto anomalo in attesa da un riavvio precedente",
  /* crash.reset */ "Reset",
  /* crash.task */ "attività",
  /* crash.fw */ "fw",
  /* crash.elf */ "elf",
  /* crash.corrupted */ "danneggiato",
  /* crash.stored_dump */ "Rapporto di arresto anomalo salvato",
  /* crash.stored_hint */ "L’età del rapporto e il suo legame con questo riavvio sono sconosciuti.",
  /* crash.backtrace */ "Stack di chiamate",
  /* crash.download */ "Scarica rapporto di arresto anomalo",
  /* crash.copy */ "Copia diagnostica",
  /* crash.dismiss */ "Elimina rapporto",
  /* crash.copied */ "Diagnostica copiata — incollarla in una segnalazione di bug",
  /* crash.copy_fail */ "Copia non riuscita — aprire manualmente /coredump e /diag",
  /* crash.ask_dump */ "Eliminare dal dispositivo? Verrà eliminato anche il core dump — scaricarlo prima per una segnalazione di bug.",
  /* crash.ask */ "Eliminare questo rapporto dal dispositivo?",
  /* crash.ask_yes */ "Elimina",
  /* crash.ask_no */ "Conserva",
  /* crash.deleted */ "Rapporto di arresto anomalo eliminato",
  /* crash.delete_fail */ "Il dispositivo non è riuscito a eliminarlo — il rapporto è ancora presente",
  /* bug.row */ "Segnala un bug",
  /* bug.title */ "Segnala un bug",
  /* bug.intro */ "Descrivere brevemente il problema. Il dispositivo aggiungerà stato, letture e registro dopo aver rimosso nomi di rete, indirizzi e nomi dei server.",
  /* bug.what */ "Cosa succede",
  /* bug.need_text */ "Descrivere prima cosa succede — bastano una o due frasi.",
  /* bug.continue */ "Prepara il rapporto",
  /* bug.step2_title */ "Controlla il rapporto",
  /* bug.step2 */ "Controllare il rapporto qui sotto. Il pulsante lo copia e apre il modulo per le issue di GitHub con la descrizione già inserita. Incollare il rapporto in “Device report”, rispondere alle domande restanti e inviare la segnalazione.",
  /* bug.collecting */ "Raccolta dei dati del dispositivo…",
  /* bug.collect_fail */ "Impossibile leggere il dispositivo — il rapporto qui sotto indica quali parti mancano.",
  /* bug.copy */ "Copia e apri GitHub",
  /* bug.download */ "Scarica .md",
  /* bug.md_hint */ "Se la copia non riesce o si preferisce un file, scaricare lo stesso rapporto in formato .md. Trascinare il file nel campo “Device report” del modulo invece di incollare il testo.",
  /* bug.copied */ "Rapporto copiato — incollarlo nel campo “Device report”",
  /* bug.copy_fail */ "Copia non riuscita — selezionare il testo qui sotto e copiarlo manualmente",
  /* bug.redacted */ "Il nome della rete, gli indirizzi, il broker e i nomi dei server sono già stati rimossi.",
  /* nav.settings */ "Impostazioni",
  /* nav.back */ "Indietro",
  /* nav.cards */ "Schede del pannello",
  /* nav.diagnosis */ "Diagnostica",
  /* nav.outdoor */ "Unità esterna",
  /* nav.settings_alert */ (n) => `Impostazioni — ${n} ${n === 1 ? "connessione non disponibile" : "connessioni non disponibili"}`,
  /* src.modbus_tag */ "modbus",
  /* src.agree */ "Le due sorgenti concordano",
  /* src.delta */ (d, u) => `Differenza ${d}${u ? " " + u : ""}`,
  /* src.disagree */ "Le due sorgenti non concordano su questo stato",
  /* conn.homehub */ "HomeHub",
  /* group.Modbus */ "Modbus",
  /* conn.title */ "Connessioni",
  /* conn.offline */ "Non in linea",
  /* conn.disabled */ "Disattivata",
  /* conn.connecting */ "Connessione…",
  /* conn.connected */ "Connessa",
  /* conn.resolving */ "Risoluzione…",
  /* conn.eth_no_cable */ "Nessun cavo",
  /* conn.eth_no_lease */ "Cavo collegato, nessun indirizzo",
  /* conn.eth_fd */ "duplex completo",
  /* conn.enabled */ "Attivata",
  /* conn.enabled_noping */ "Attivata, l'host non risponde al ping",
  /* conn.synced */ "Sincronizzata",
  /* conn.syncing */ "Sincronizzazione…",
  /* conn.error */ (e) => "Errore: " + e,
  /* conn.connected_to */ (s) => "Connesso a " + s,
  /* conn.aria */ (label, state) => `${label}: ${state}. Toccare per modificare.`,
  /* modbus.err.mdns_not_found */ "Nessun HomeHub trovato tramite mDNS.",
  /* modbus.err.no_address */ "Non è configurato alcun indirizzo HomeHub.",
  /* modbus.err.resolve_failed */ "Impossibile risolvere l'indirizzo HomeHub.",
  /* modbus.err.connect_timeout */ "Connessione scaduta — HomeHub non è raggiungibile.",
  /* modbus.err.connection_refused */ "HomeHub è raggiungibile, ma la porta Modbus TCP è chiusa.",
  /* modbus.err.network_unreachable */ "Nessun percorso di rete verso HomeHub.",
  /* modbus.err.host_unreachable */ "HomeHub non è raggiungibile in rete.",
  /* modbus.err.connect_failed */ "Connessione a HomeHub non riuscita.",
  /* modbus.err.request_failed */ itMb("Impossibile creare la richiesta Modbus", "per il"),
  /* modbus.err.send_timeout */ itMb("Tempo scaduto durante l'invio della richiesta Modbus"),
  /* modbus.err.send_failed */ itMb("Impossibile inviare la richiesta Modbus"),
  /* modbus.err.response_timeout */ itMb("Tempo scaduto in attesa della risposta di HomeHub"),
  /* modbus.err.connection_closed */ itMb("HomeHub ha chiuso la connessione"),
  /* modbus.err.receive_failed */ itMb("Impossibile leggere la risposta di HomeHub"),
  /* modbus.err.invalid_response */ itMb("Risposta Modbus non valida"),
  /* modbus.err.internal_error */ "Errore interno del ciclo di polling Modbus.",
  /* modbus.err.exception */ (r, n, why) => `HomeHub ha rifiutato il registro ${r || "?"} (eccezione ${n}: ${why}).`,
  /* modbus.exc.1 */ "funzione non consentita",
  /* modbus.exc.2 */ "indirizzo dati non consentito",
  /* modbus.exc.3 */ "valore dati non consentito",
  /* modbus.exc.4 */ "guasto del dispositivo",
  /* modbus.exc.5 */ "richiesta confermata",
  /* modbus.exc.6 */ "dispositivo occupato",
  /* modbus.exc.8 */ "errore di parità della memoria",
  /* modbus.exc.10 */ "percorso gateway non disponibile",
  /* modbus.exc.11 */ "il destinatario non ha risposto",
  /* modbus.exc.unknown */ "motivo sconosciuto",
  /* card.model */ "Modello",
  /* card.hplink */ "Collegamento pompa di calore",
  /* card.online */ "In linea",
  /* card.uptime */ "Tempo di attività",
  /* card.freeheap */ "Memoria libera",
  /* card.maxalloc */ "Blocco libero più grande",
  /* card.offline */ "Non in linea",
  /* card.protocol */ "Protocollo",
  /* card.rxpin */ "Pin RX",
  /* card.txpin */ "Pin TX",
  /* card.capacity */ "Capacità",
  /* card.hplink_help */ "Indica se l'ESP32 sta ricevendo risposte valide dalla pompa di calore tramite X10A.",
  /* card.protocol_help */ "X10A-I e X10A-S sono i due formati di trama supportati dall'interfaccia di servizio. Il firmware rileva il formato dalle risposte valide.",
  /* card.rxpin_help */ "GPIO su cui l'ESP32 riceve i dati X10A dalla pompa di calore. Quando il collegamento è offline, il selettore avvia un nuovo tentativo di rilevamento automatico con la coppia scelta.",
  /* card.txpin_help */ "GPIO su cui l'ESP32 invia le richieste X10A alla pompa di calore. RX e TX devono essere diversi e corrispondere al cablaggio fisico.",
  /* card.capacity_iu */ "Capacità (unità interna)",
  /* card.candidates */ "Modelli possibili",
  /* card.oueeprom */ "ID unità esterna",
  /* card.checkup */ "Diagnostica impianto · 24 h",
  /* service.title */ "Circuito frigo (risc.)",
  /* service.state.waiting */ "IN ATTESA",
  /* service.state.observing */ "REGISTRA",
  /* service.state.limited */ "PARZIALE",
  /* service.state.interrupted */ "IN PAUSA",
  /* service.short.observing */ (d) => `REGISTRA · ${d}`,
  /* service.short.limited */ (d) => `REG. · ${d} · Parziale`,
  /* service.reason.unsupported_profile */ "Questo modello non fornisce tutte le letture necessarie.",
  /* service.reason.compressor_not_running */ "Il compressore non è in funzione.",
  /* service.reason.unsupported_or_unknown_mode */ "Riscaldamento ambiente normale non confermato.",
  /* service.reason.dhw_path */ "La pompa di calore sta riscaldando l’acqua sanitaria.",
  /* service.reason.defrost */ "L’unità esterna è in sbrinamento.",
  /* service.reason.unit_fault */ "La pompa di calore segnala un guasto o un avviso.",
  /* service.reason.special_controller_phase */ "È attiva una breve fase di avvio o regolazione speciale.",
  /* service.reason.missing_fresh_signal */ "Manca almeno una lettura attuale necessaria.",
  /* service.reason.poll_gap */ "La connessione X10A è stata interrotta o messa intenzionalmente in pausa.",
  /* service.window */ (d, n) => `${d} · ${n} ${n === 1 ? "lettura attuale" : "letture attuali"}`,
  /* service.help.observing */ "Registrazione di questo ciclo di riscaldamento.",
  /* service.help.limited */ "Registrazione passiva di questo ciclo di riscaldamento; il contesto opzionale è incompleto.",
  /* service.help.interrupted */ "Riparte al prossimo ciclo di riscaldamento idoneo.",
  /* service.common */ "Un ciclo di riscaldamento, separato dai controlli di 24 h. Nessuna diagnosi di carica di refrigerante o intervalli normali. Valvola: comando, non posizione misurata.",
  /* check.fault */ "Guasto dell'unità",
  /* check.dhw_loss */ "Raffreddamento ACS",
  /* check.cycling */ "Avvii compressore",
  /* check.defrost */ "Sbrinamento",
  /* check.pressure */ "Pressione acqua",
  /* check.flow */ "Portata min.",
  /* check.flow.lowest */ "Portata minima in riscaldamento",
  /* check.flow.runup */ "Le misure contano dopo almeno dieci minuti di riscaldamento continuo degli ambienti.",
  /* check.flow.assessment */ "Il manuale di installazione indica la portata minima per ogni modello e modalità di funzionamento. Una portata troppo bassa può causare l’errore 7H.",
  /* check.flow.explain */ "La portata indica quanti litri d’acqua attraversano la pompa di calore ogni minuto.",
  /* check.flow.show */ "Mostra un minimo nel grafico",
  /* check.flow.readout */ (value) => `In questo intervallo è stato misurato almeno un valore di ${value}. Il riscaldamento degli ambienti era attivo da almeno dieci minuti.`,
  /* check.flow.locations_missing */ "L’orario delle misure precedenti con questo valore non è stato salvato.",
  /* check.flow.unavailable */ "Mancano le misure necessarie per determinare la portata minima in riscaldamento.",
  /* check.flow.waiting */ "In attesa di un periodo di riscaldamento che soddisfi le condizioni di misura.",
  /* check.heater */ "Resistenze",
  /* check.retries */ "Contatori protezione",
  /* check.status.ok */ "OK",
  /* check.status.info */ "NOTA",
  /* check.status.warn */ "AVVISO",
  /* check.status.collecting */ "VERIFICA",
  /* check.status.observation */ "MISURA",
  /* check.status.experimental */ "IN PROVA",
  /* check.status.unavailable */ "N/D",
  /* check.dhw.maximum */ "Massimo raffreddamento del serbatoio",
  /* check.dhw.waiting */ "In attesa di una finestra di un’ora idonea.",
  /* check.dhw.no_window */ "Nessuna finestra di un’ora completata nelle ultime 24 h.",
  /* check.dhw.locations_missing */ "Nel grafico attuale non è disponibile alcuna finestra temporale per le letture precedenti con questo valore.",
  /* check.dhw.stale */ "Le letture attuali del raffreddamento del serbatoio mancano o sono obsolete; le finestre evidenziate sono storiche.",
  /* check.dhw.shape_step */ "Calo rapido della temperatura in quest’ora — compatibile con prelievo di acqua calda o rapido rimescolamento.",
  /* check.dhw.shape_steady */ "Raffreddamento continuo senza sbalzi — compatibile con dispersioni da fermo, circolazione naturale o ricircolo attivo.",
  /* check.dhw.circ_on */ "La pompa di ricircolo esterna era attiva in quest’ora (≥ 5 min), in linea con una perdita da ricircolo.",
  /* check.dhw.circ_off */ "La pompa di ricircolo esterna è rimasta spenta per almeno 2 ore, rendendo improbabile una perdita esterna qui.",
  /* check.dhw.pump_off */ "La pompa interna era ferma, rendendo improbabile una perdita tramite la valvola a 3 vie; il solo R5T non prova la causa.",
  /* check.dhw.pump_on */ "La pompa di riscaldamento interna era attiva, quindi una perdita tramite la valvola a 3 vie resta possibile; il solo R5T non prova la causa.",
  /* check.dhw.range_rate */ (avg, max) => `Media ${avg} · max. ${max}`,
  /* check.dhw.shape_step_range */ "Calo rapido della temperatura in ogni ora — compatibile con prelievi di acqua calda o rapido rimescolamento.",
  /* check.dhw.shape_mixed */ (step, total) => `Calo rapido della temperatura in ${step} ore su ${total} e raffreddamento continuo nelle restanti — compatibile con prelievi insieme a dispersioni da fermo o ricircolo.`,
  /* check.dhw.circ_on_range */ "La pompa di ricircolo esterna era attiva in ogni ora (≥ 5 min ciascuna), in linea con una perdita da ricircolo.",
  /* check.dhw.circ_on_part */ (on, total) => `La pompa di ricircolo esterna era attiva in ${on} ore su ${total} (≥ 5 min), in linea con una perdita parziale da ricircolo.`,
  /* check.dhw.pump_on_range */ "La pompa di riscaldamento interna era attiva in ogni ora, quindi una perdita tramite la valvola a 3 vie resta possibile; il solo R5T non prova la causa.",
  /* check.dhw.pump_on_part */ (on, total) => `La pompa di riscaldamento interna era attiva in ${on} ore su ${total}, quindi una perdita tramite la valvola a 3 vie resta possibile; il solo R5T non prova la causa.`,
  /* check.dhw.circ_label */ "Pompa di ricircolo esterna",
  /* check.dhw.summary_phases */ (n) => `${n} fase/i di raffreddamento marcato (≥ 0,8 °C/h) in 24 h.`,
  /* check.dhw.summary_circ_on */ (name, withPump, total) => `${name} attiva in ${withPump} su ${total} fasi marcate.`,
  /* check.dhw.summary_circ_off */ (name) => `${name} è rimasta spenta (≥ 2 h) durante le fasi marcate rilevate.`,
  /* check.detail.value_label */ "Valore:",
  /* check.detail.assessment_label */ "Valutazione:",
  /* check.detail.ok */ "La regola non è scattata nei dati leggibili.",
  /* check.detail.info */ "Indizio osservato; il limite è spiegato sotto.",
  /* check.detail.warn */ "Errore dell’unità o pressione bassa prolungata osservata.",
  /* check.detail.fault.error */ "L'unità sta segnalando un errore. Il codice esatto è nella scheda “Funzionamento”.",
  /* check.detail.fault.warning */ "L'unità sta segnalando un avviso o una precauzione, non un errore. Il codice esatto è nella scheda “Funzionamento”.",
  /* check.detail.fault.past */ "Nessun messaggio attivo; ne è stato registrato uno nel periodo. La scomparsa non dimostra causa né risoluzione.",
  /* check.detail.fault.past_unknown */ "È stato registrato un messaggio; lo stato attuale del guasto non è leggibile.",
  /* check.detail.collecting */ (a, b) => `Segnali leggibili: ${a} su ${b} richiesti.`,
  /* check.detail.collecting_unknown */ "Nessuna valutazione attuale.",
  /* check.detail.observation */ "Solo osservazione; nessun limite universale OK/AVVISO.",
  /* check.detail.experimental */ "Contatori sperimentali; stabilità non esclude limitazioni.",
  /* check.detail.unavailable */ "Nessun segnale valutabile in questo profilo.",
  /* check.starts */ (n) => `${n} ${n === 1 ? "avvio" : "avvii"}`,
  /* check.cycling.total_24h */ (s) => `${s} nelle ultime 24 ore.`,
  /* check.cycling.short */ "I cicli di riscaldamento sono brevi in media.",
  /* check.cycling.normal */ "In media i cicli di riscaldamento durano abbastanza.",
  /* check.cycling.few */ "Ancora troppo pochi cicli di riscaldamento.",
  /* check.cycling.waiting */ "Servono più dati.",
  /* check.cycling.class_unavailable */ "L’impianto fornisce troppo pochi dati per valutare i cicli di riscaldamento.",
  /* check.cycling.unavailable */ "Nessun dato dal compressore.",
  /* check.cycling.stale */ "Al momento mancano misurazioni.",
  /* check.cycling.bursts_legend */ "Raffiche di cicli brevi",
  /* check.cycling.short_burst_runs */ (n) => `${n} cicli di riscaldamento brevi`,
  /* check.cycling.starts_legend */ "Avvii",
  /* check.cycling.tap_hour_hint */ "Tocca un’ora o una raffica del grafico per vedere avvii e dettagli.",
  /* check.cycling.hour_active_runs */ (n) => `${n} ${n === 1 ? "ciclo attivo" : "cicli attivi"}`,
  /* check.cycling.hour_idle */ "Compressore spento — nessun avvio in questa ora.",
  /* check.cycling.hour_gap */ "Nessuna misurazione registrata in questa ora.",
  /* check.cycling.hour_restored_only */ "Avvii ripristinati dalla memoria prima del riavvio; tempi dei cicli non disponibili.",
  /* check.cycling.hour_steady */ "Funzionamento stabile senza raffiche di cicli brevi.",
  /* check.cycling.hour_spanning */ "Ciclo continuo oltre il confine orario.",
  /* check.cycling.hour_dhw */ "Produzione ACS senza raffiche di cicli brevi.",
  /* check.cycling.running_now */ "In corso",
  /* check.cycling.locations_missing */ "I marcatori delle raffiche di cicli brevi sono fuori dallo storico del compressore attualmente disponibile.",
  /* check.cycling.stale_bands */ "La fonte diagnostica non è aggiornata — le raffiche segnate mostrano le ultime osservazioni registrate.",
  /* check.cycling.modbus_no_cause */ "Modbus segnala solo lo stato acceso/spento del compressore; le cause dettagliate di arresto richiedono X10A.",
  /* check.cycling.run_start */ "Avvio",
  /* check.cycling.run_stop */ "Arresto",
  /* check.cycling.run_duration */ "Durata",
  /* check.cycling.run_stop_unknown */ "Motivo non registrato",
  /* check.cycling.saved_starts */ (s) => `Di questi, ${s} sono stati ripristinati dalla cronologia salvata prima dell’ultimo riavvio.`,
  /* check.cycling.col_stop */ "Perché si è fermato",
  /* check.cycling.stop_low_flow */ "Mandata troppo calda · portata bassa",
  /* check.cycling.stop_low_rps */ "Mandata troppo calda · bassa potenza",
  /* check.cycling.stop_req_off */ "Nessuna richiesta di riscaldamento",
  /* check.cycling.stop_tgt_drop */ "Target mandata abbassato",
  /* check.cycling.stop_defrost */ "Pausa per sbrinamento",
  /* check.cycling.stop_defrost_done */ "Sbrinamento completato",
  /* check.cycling.stop_dhw */ "Passaggio ad ACS",
  /* check.cycling.stop_normal_dhw */ "ACS completata",
  /* check.cycling.stop_normal */ "Fermato dal controllo",
  /* check.cycling.out_cond */ (v) => ` (${v} est.)`,
  /* check.cycling.find_low_flow */ (minFlow, typ) => `Cicli brevi, bassa portata: mandata oltre target in minuti a ${minFlow}${typ}.`,
  /* check.cycling.find_low_rps */ (flow, cond) => `Cicli brevi, bassa potenza${cond}: mandata oltre target poco dopo avvio (${flow}).`,
  /* check.cycling.find_control */ "Stop da controllo: nessuna richiesta o target mandata abbassato.",
  /* check.cycling.find_defrost_dhw */ (cond) => `Sbrinam. & ACS${cond}: pausa per sbrinamento e ACS.`,
  /* check.cycling.find_defrost */ (cond) => `Sbrinamento${cond}: pausa per sbrinare.`,
  /* check.cycling.find_dhw */ "ACS: pausa per ACS.",
  /* check.cycling.find_short_other */ (n) => `Raffica breve di riscaldamento: ${n} cicli brevi senza una sola causa ripetuta di arresto.`,
  /* check.cycling.phase_pause */ "Pausa",
  /* check.cycling.start_tgt */ "Target mandata alzato",
  /* check.cycling.start_after_defrost */ "Ripresa dopo sbrinamento",
  /* check.cycling.start_after_dhw */ "Ripresa dopo ACS",
  /* check.cycling.start_defrost */ "Sbrinamento",
  /* check.cycling.cond_tag */ (lwt, tgt) => tgt ? `mandata ${lwt}, target ${tgt}` : `mandata ${lwt}`,
  /* check.cycling.rwt_tag */ (rwt) => `ritorno ${rwt}`,
  /* check.cycling.typ_tag */ (typ) => `, tipico ${typ}`,
  /* check.cycling.cause_unavailable */ "Motivo non registrato",
  /* check.cycling.cause_older_unavailable */ "Per questi cicli precedenti non sono disponibili dettagli salvati sull’avvio e sull’arresto.",
  /* check.heater_context.categories */ "flag di emergenza|stato di errore|sbrinamento/recupero|circuito acqua calda|flag Silent Mode|esterno ≤+2°C|esterno >+2°C|compressore segnalato fermo|Silent Mode + riscaldamento con clima mite",
  /* check.heater_context.states */ "Fonte non confermata|Osservazioni senza data|24 h incomplete|Archivio non ancora validato|Salvataggio in attesa|Archivio non disponibile: record danneggiati o non letti|Ora incerta|Saturazione: limiti inferiori|Non supportato",
  /* check.heater_context.notice */ "Almeno 15 minuti di riscaldatore segnalato con Silent Mode, riscaldamento e clima mite: avviso provvisorio del progetto.",
  /* check.heater_insp.runtime */ "Tempo ON segnalato (24 h)",
  /* check.heater_insp.zero */ "Nessun tempo ON segnalato nelle ultime 24 h.",
  /* check.heater_insp.zero_cov */ (d) => `Nessun tempo ON segnalato su ${d} di osservazione nelle ultime 24 h.`,
  /* check.heater_insp.active */ "Segnalato attivo nelle ultime 24 h.",
  /* check.heater_insp.active_cov */ (d) => `Segnalato attivo durante ${d} di osservazione nelle ultime 24 h.`,
  /* check.heater_insp.active_ctx */ (list) => `Osservato insieme a: ${list}.`,
  /* check.heater_insp.active_unclassified */ "Segnalato attivo nelle ultime 24 h senza un contesto classificato.",
  /* check.heater_insp.active_unclassified_cov */ (d) => `Segnalato attivo durante ${d} di osservazione nelle ultime 24 h senza un contesto classificato.`,
  /* check.heater_insp.archive_incomplete */ "L’archivio dei contesti di 24 h è incompleto.",
  /* check.heater_insp.stale */ "Le letture attuali mancano o non sono aggiornate.",
  /* check.heater_insp.limit */ "La durata del flag non è energia elettrica e non dimostra causa né necessità; i segnali mancanti o tra i campioni restano sconosciuti.",
  /* check.heater_insp.waiting */ "In attesa di osservazioni di 24 h sul riscaldatore.",
  /* check.heater_insp.unavailable */ "La diagnosi di 24 h del riscaldatore non è disponibile per questa fonte.",
  /* check.limit_deficit.title */ "Flag di limitazione osservati e deficit stabilizzato rispetto al target",
  /* check.limit_deficit.columns */ "Metrica / limitatore|Attivo / durata|Sovrapposizione deficit",
  /* check.limit_deficit.channels */ "Limite scarico|Limite corrente inv.|Limite alta pressione|Limite bassa pressione|Limite aletta|Altro limite|Silent Mode|Low noise|Limite di potenza",
  /* check.limit_deficit.totals */ "Riscaldamento|Stabilizzato (≥900 s)|Deficit stabilizzato (≤−2.0 K)|Serie max di deficit|Deficit con limitatore|Deficit non limitato|Stato limitatore sconosciuto|Scostamento minimo|Tempo limitatore leggibile|Livelli di potenza",
  /* check.limit_deficit.notices */ "Nota provvisoria: ≥30 min di deficit stabilizzato continuo.|Nota provvisoria: ≥30 min di deficit stabilizzato con almeno un limitatore attivo.",
  /* check.limit_deficit.rule */ "Osservazioni provvisorie del progetto: interruzioni ≤15 s; 900 s continui di riscaldamento pre-BUH confermato con target principale stabile; soglia ≤−2.0 K; avvisi a 1.800 s.",
  /* check.limit_deficit.limits */ "Non dimostra capacità, dimensionamento né causalità. I punti mancanti o bloccati restano sconosciuti. Il limite di potenza riguarda solo i livelli dichiarati.",
  /* check.min */ (m) => `${m} min`,
  /* check.hour.latest */ "Ultimo intervallo",
  /* check.hour.earlier */ (h) => `${h} h prima`,
  /* check.hour.other */ "Altro / sconosciuto",
  /* check.fault_err */ "Guasto attivo",
  /* check.fault_warn */ "Avviso attivo",
  /* check.fault_past */ "Prima attivo",
  /* check.fault_none */ "Nessuno attivo",
  /* check.fault_unknown */ "Sconosciuto",
  /* check.fault_past_unknown */ "Passato · incerto",
  /* check.fault_since_short */ (d) => `da ${d}`,
  /* check.fault_ago_short */ (d) => `${d} fa`,
  /* check.fault_hero_ok */ (d) => `Nessun guasto o avviso segnalato in ${d} di osservazione su 24 h.`,
  /* check.fault_latched_only */ "Segnale di guasto memorizzato comunicato dalla pompa di calore; nessun episodio datato rientra nelle 24 h registrate.",
  /* check.fault_unit_outdoor */ "Unità esterna",
  /* check.fault_unit_indoor */ "Unità interna",
  /* check.fault_unit_both */ "Esterna + interna",
  /* check.fault_secondary */ (s) => `Attivo anche: ${s}`,
  /* check.fault_stop_ongoing */ "attivo",
  /* check.fault_stop_unknown */ "incerto",
  /* check.fault_col_code */ "Codice",
  /* check.fault_col_meaning */ "Significato",
  /* check.fault_ok_label */ "Senza guasti",
  /* check.fault_gap_label */ "Non misurato",
  /* check.fault_severity_caution */ "Attenzione",
  /* check.retry_seen */ "Aumento",
  /* check.retry_none */ "Nessun aumento",
  /* check.retry_hero_none */ (d) => `Nessuno dei cinque contatori di protezione è aumentato in ${d} di osservazione comparabile.`,
  /* check.retry_hero_none_short */ "Nessuno dei cinque contatori di protezione è aumentato in letture comparabili.",
  /* check.retry_hero_seen */ (d) => `Rilevato aumento di un contatore di protezione in ${d} di osservazione comparabile.`,
  /* check.retry_hero_seen_short */ "Rilevato aumento di un contatore di protezione in letture comparabili.",
  /* check.retry_hero_collecting */ "In attesa di letture consecutive leggibili di tutti i cinque contatori e dello stato del compressore.",
  /* check.retry_counters_legacy */ "Almeno un contatore è aumentato, ma questo stato non indica quale.",
  /* check.retry_monitored */ "Aree di protezione monitorate",
  /* check.retry_counter.discharge_temp */ "Temp. di mandata",
  /* check.retry_counter.inv_current */ "Corrente inverter",
  /* check.retry_counter.high_pressure */ "Alta pressione",
  /* check.retry_counter.low_pressure */ "Bassa pressione",
  /* check.retry_counter.fin_temp */ "Dissipatore inverter",
  /* service.flow.comp */ "1. Compressore",
  /* service.flow.high */ "2. Alta press.",
  /* service.flow.valve */ "3. Valvola",
  /* service.flow.low */ "4. Bassa press.",
  /* service.stage.comp */ "1. Compressore",
  /* service.stage.high */ "2. Lato alta pressione",
  /* service.stage.valve */ "3. Valvola di espansione",
  /* service.stage.low */ "4. Lato bassa pressione",
  /* service.metric.comp */ "Compressore",
  /* service.metric.disch */ "Temperatura di mandata del gas",
  /* service.metric.eev */ "Comando valvola di espansione",
  /* service.metric.hp */ "Alta pressione",
  /* service.metric.lp */ "Bassa pressione",
  /* service.diffs.title */ "Differenze di temperatura (stimate)",
  /* service.diffs.note */ "Differenze pressione-saturazione nella stessa scansione da coppie di catalogo. Le posizioni dei sensori non sono verificate singolarmente; i valori negativi restano visibili. Nessun intervallo normale né diagnosi di carica.",
  /* service.metric.sat_water */ "Sat. − mandata acqua (stima)",
  /* service.metric.sat_liq */ "Sat. − liquido interno (R3T)",
  /* service.metric.suc_low_sat */ "Aspirazione − sat. bassa press. (stima)",
  /* service.metric.disch_high_sat */ "Mandata gas − sat. alta press.",
  /* check.hydronic.agree_labels */ "Solo pompa R1T−R4T|Solo pompa R2T−R1T|Stato concordanza|Limiti concordanza",
  /* check.hydronic.agree_reasons */ "Portata sotto 5,0 l/min|Compressore attivo|Riscaldatore attivo o ambiguo|Valvola 3 vie cambiata|Temperature non stazionarie",
  /* check.hydronic.agree_limits */ "R2T non disponibile|Percorso ACS incluso",
  /* check.hydronic.agree_meta */ "finestre|letture|Solo concordanza passiva; nessuna calibrazione; calore esterno non escluso.",
  /* service.metric.range */ (a, b, c, d) => `min. ${a} · media ${b} · max. ${c} ${d}`,
  /* service.metric.mean */ (v, u) => `media ${v} ${u}`,
  /* service.metric.minmax */ (a, b, u) => `min. ${a} · max. ${b} ${u}`,
  /* service.metric.samples */ n => `${n} ${n === 1 ? "lettura ammessa" : "letture ammesse"}`,
  /* service.metric.input_none */ "Nessun ingresso selezionato",
  /* service.metric.meta_limit */ "I conteggi sono letture ammesse, non copertura temporale. Un ingresso selezionato non prova una lettura attuale.",
  /* service.eev.note */ "Solo comando · non posizione misurata",
  /* service.limits.title */ "Conteggi e limiti",
  /* service.limit.special_phases_unavailable */ "Segnali fasi di controllo",
  /* service.limit.temperature_context_incomplete */ "Temp. aspirazione/liquido",
  /* service.limit.pressure_sides_incomplete */ "Entrambi i lati di pressione",
  /* service.limit.outdoor_context_incomplete */ "Temp. aria esterna/batteria",
  /* service.row.limits */ "Contesto incompleto:",
  /* check.detail.period_label */ "Periodo dei dati:",
  /* check.detail.period */ (a) => `${a}, massimo 24 h; possibili lacune`,
  /* check.detail.age_label */ "Età dell’ultima misura:",
  /* check.detail.fault.ok */ "Nessun messaggio attuale o salvato nei segnali di guasto leggibili.",
  /* check.defrost.normal */ "Brevi sbrinamenti sono comuni con tempo freddo e umido. La quota di sbrinamento indica quanta parte del tempo di funzionamento del compressore con stato di sbrinamento leggibile è stata dedicata allo sbrinamento.",
  /* check.defrost.modbus.about */ "Modbus usa lo stesso segnale per lo sbrinamento e la preparazione al riavvio del compressore.",
  /* check.defrost.modbus.normal */ "Il segnale è inattivo a regime stabile. Può attivarsi in entrambe le fasi.",
  /* check.defrost.starts_label */ "Avvii di sbrinamento osservati",
  /* check.defrost.share */ "Quota di sbrinamento",
  /* check.defrost.notice */ "Quota di sbrinamento elevata",
  /* check.detail.pressure.info */ "Bassa",
  /* check.detail.pressure.warn */ "Critica",
  /* check.detail.pressure.ok */ "Normale",
  /* check.pressure.finding */ "Esito confermato",
  /* check.pressure.sustained */ (a) => `Pressione pari o inferiore a ${a} per almeno 60 secondi consecutivi.`,
  /* check.pressure.clear */ "Nessuna pressione bassa prolungata confermata.",
  /* check.pressure.rules */ "Come viene valutata la pressione?",
  /* check.pressure.unavailable */ "Diagnosi della pressione X10A non disponibile.",
  /* check.pressure.pending */ "Valore nella fascia critica. La durata è ancora sconosciuta.",
  /* check.detail.source_stale */ "Nessuna lettura X10A recente; stato attuale sconosciuto. Storia conservata.",
  /* check.detail.current_label */ "≤1,0 bar bassa",
  /* check.detail.minimum_time_label */ "≤0,5 bar critica",
  /* check.detail.coverage_missing */ (a) => `Tempo leggibile mancante: ${a} s.`,
  /* values.waiting */ "In attesa del primo polling…",
  /* values.sg_x10a_mode */ "Modalità Smart Grid (contatti X10A)",
  /* group.Operation */ "Funzionamento",
  /* group.Domestic hot water */ "Acqua calda sanitaria",
  /* group.Water circuit */ "Circuito idraulico",
  /* group.Refrigerant / outdoor */ "Refrigerante / esterno",
  /* group.Electrical */ "Elettrico",
  /* group.Device */ "Dispositivo",
  /* group.Other values */ "Altri valori",
  /* group.Protection */ "Protezione",
  /* group.Values */ "Valori",
  /* state.on */ "ACCESO",
  /* state.off */ "SPENTO",
  /* enum.auto */ "Auto",
  /* enum.heating */ "Riscaldamento",
  /* enum.cooling */ "Raffrescamento",
  /* enum.no_error */ "Nessun errore",
  /* enum.fault */ "Guasto",
  /* enum.warning */ "Avviso",
  /* enum.space_heating */ "Riscaldamento ambienti",
  /* enum.dhw */ "ACS",
  /* enum.free_running */ "Funzionamento libero",
  /* enum.forced_off */ "Spegnimento forzato",
  /* enum.recommended_on */ "Accensione consigliata",
  /* enum.forced_on */ "Accensione forzata",
  /* enum.space_cooling */ "Raffrescamento degli ambienti",
  /* enum.none */ "Nessuno",
  /* enum.reduced */ "Ridotto",
  /* enum.automatic */ "Automatico",
  /* enum.manual */ "Manuale",
  /* enum.actuator */ "Attuatore",
  /* enum.tank_heat_up */ "Riscaldamento del serbatoio",
  /* enum.fixed */ "Fisso",
  /* enum.weather_dependent */ "Climatico",
  /* enum.fixed_scheduled */ "Fisso + programmato",
  /* enum.weather_dependent_scheduled */ "Climatico + programmato",
  /* enum.reheat */ "Riscaldamento continuo",
  /* enum.schedule_reheat */ "Programmato + continuo",
  /* enum.scheduled */ "Programmato",
  /* a4.quiet_selection */ "Selezione della modalità silenziosa",
  /* a4.quiet_active */ "Modalità silenziosa attiva",
  /* a4.holiday_active */ "Modalità vacanza attiva",
  /* a4.heating_offset */ "Correzione del riscaldamento in base alla temperatura esterna, zona principale",
  /* a4.imposed_power_limit */ "Limite di potenza imposto",
  /* a4.pre_phe_outdoor */ "Temperatura dell’acqua prima dello scambiatore a piastre esterno",
  /* a4.main_target */ "Obiettivo di riscaldamento/raffrescamento, zona principale",
  /* a4.quiet_help */ "Seleziona Spento, Automatico o Manuale per il funzionamento silenzioso. Non indica se la modalità silenziosa è attualmente attiva; il livello o la programmazione selezionati possono ancora prevedere Spento.",
  /* a4.quiet_active_help */ "Bit discreto FC02 che indica se la modalità silenziosa è attiva ora. Selezionare Automatico o Manuale non prova attività in corso.",
  /* a4.holiday_active_help */ "Bit discreto FC02 che indica se la modalità vacanza è attualmente attiva sull’unità.",
  /* a4.current_help */ "Indica Nessuno, Riscaldamento o Raffrescamento per la climatizzazione degli ambienti. Va letto insieme all’indicatore di funzionamento normale; non dimostra che il compressore sia in funzione.",
  /* a4.limit_help */ "Il limite di potenza elettrica imposto, non il consumo misurato. Il funzionamento di protezione può superare questa impostazione.",
  /* a4.demand_help */ "Indica Funzionamento libero, Spegnimento forzato, Accensione forzata, Accensione consigliata o Ridotto come risposta alla domanda energetica. Questi codici numerici differiscono dalla selezione Smart Grid configurata.",
  /* a4.operation_help */ "Indica Arresto, Riscaldamento del serbatoio, Riscaldamento ambienti, Raffrescamento ambienti o Funzionamento dell’attuatore. È uno stato segnalato, non una prova di trasferimento termico utile.",
  /* a4.heating_offset_help */ "Sposta la curva di riscaldamento climatica della zona principale in kelvin. È una correzione, non una temperatura misurata né il valore completo della temperatura obiettivo dell’acqua.",
  /* a4.pre_phe_outdoor_help */ "Temperatura dell’acqua prima dello scambiatore a piastre esterno. Il sensore è sul lato acqua: non misura l’aria esterna né il refrigerante.",
  /* a4.flow_help */ "La scala della portata Altherma 4 non è verificata. Il valore in L/min usa la conversione esistente; confrontarlo con la lettura dell'unità prima di valutare le prestazioni.",
  /* a4.pump_help */ "La guida Altherma 4 indica la velocità della pompa, ma riporta L/min. L'unità % visualizzata è un'ipotesi non verificata; confrontarla con la lettura dell'unità.",
  /* a4.pressure_help */ "La scala della pressione Altherma 4 non è verificata. Il valore in bar usa la conversione esistente; confrontarlo con la lettura dell'unità prima di valutare la pressione.",
  /* a4.demand_response */ "Modalità di risposta alla domanda",
  /* a4.unit_operation */ "Stato di funzionamento dell’unità",
  /* a4.cooling_offset */ "Correzione climatica in raffrescamento, zona principale",
  /* a4.add_target */ "Obiettivo riscaldamento/raffrescamento, zona aggiuntiva",
  /* a4.abnormality_counter */ "Contatore anomalie utente",
  /* a4.cooling_offset_help */ "Sposta in kelvin la curva climatica di raffrescamento della zona principale. È una correzione, non una temperatura misurata né il setpoint completo dell’acqua.",
  /* a4.abnormality_help */ "Conteggio cumulativo delle anomalie utente registrate dall’unità. Un valore invariato diverso da zero indica eventi passati, non un guasto attivo; verificare Anomalia unità e relativo codice guasto.",
  /* a4.shutoff_valve */ "Valvola di intercettazione",
  /* a4.buh_relay */ (n) => `Relè resistenza ausiliaria ${n}`,
  /* a4.tank_boiler */ "Caldaia accumulo",
  /* a4.bivalent */ "Bivalente",
  /* a4.antifrost */ "Stato antigelo",
  /* a4.freeze_prev */ "Protezione antigelo tubazioni",
  /* a4.defrost_discrete */ "Sbrinamento",
  /* a4.main_zone_run */ "Zona principale attiva",
  /* a4.add_zone_run */ "Zona aggiuntiva attiva",
  /* a4.powerful_dhw_req */ "Richiesta ACS rapida",
  /* a4.manual_dhw_req */ "Richiesta ACS manuale",
  /* a4.emergency_active */ "Emergenza attiva",
  /* a4.limit_accept */ "Accettazione limite imposto",
  /* a4.boost_setpoint */ "Setpoint boost ACS (Powerful)",
  /* a4.manual_dhw */ "Riscaldamento ACS singolo (Manuale)",
  /* a4.manual_dhw_setpoint */ "Setpoint ACS singolo (Manuale)",
  /* a4.lwt_add_heat */ "Setpoint mandata riscaldamento zona agg.",
  /* a4.lwt_add_cool */ "Setpoint mandata raffrescamento zona agg.",
  /* a4.add_heating_offset */ "Scostamento climatico riscaldamento, zona agg.",
  /* a4.add_cooling_offset */ "Scostamento climatico raffrescamento, zona agg.",
  /* a4.wd_heat_main */ "Modo climatico riscaldamento, zona princ.",
  /* a4.wd_cool_main */ "Modo climatico raffrescamento, zona princ.",
  /* a4.rt_req_main */ "Richiesta termostato, zona principale",
  /* a4.rt_req_add */ "Richiesta termostato, zona aggiuntiva",
  /* a4.room_heat_add */ "Setpoint ambiente riscaldamento, zona agg.",
  /* a4.room_cool_add */ "Setpoint ambiente raffrescamento, zona agg.",
  /* a4.dhw_mode */ "Impostazione modalità ACS",
  /* a4.fc02_status_help */ "Flag di stato letto da un ingresso discreto FC02 Altherma 4.",
  /* a4.buh_relay_help */ "Stato di un relè del riscaldatore di riserva (bit FC02).",
  /* a4.limit_accept_help */ "Limite di potenza accettato (falso in manutenzione).",
  /* a4.fc03_setting_help */ "Impostazione di sola lettura da un registro holding FC03 Altherma 4.",
  /* enum.unknown */ (n) => `Sconosciuto (${n})`,
  /* chip.space_on */ "Clima acceso",
  /* chip.space_off */ "Clima spento",
  /* chip.quiet */ "Silenzioso",
  /* schem.sg_boost */ "RINFORZO",
  /* sg.mode0 */ "Libero",
  /* sg.mode1 */ "Arresto forzato",
  /* sg.mode2 */ "Avvio consigliato",
  /* sg.mode3 */ "Avvio forzato",
  /* schem.to_dhw */ "3WV → ACS",
  /* schem.to_space */ "3WV → ambienti",
  /* normal.label */ "Normale:",
  /* meaning.label */ "Come interpretarlo:",
  /* hist.title */ "Ultime 24 ore",
  /* hist.recorded */ (h) => `Registrato · ${h} h`,
  /* hist.now */ "ora",
  /* hist.ago */ (h) => `${h} h fa`,
  /* hist.retained */ "Ultimo campione ricevuto",
  /* hist.before_retained */ (h) => `${h} h prima dell’ultimo campione ricevuto`,
  /* hist.loading */ "Caricamento andamento…",
  /* hist.none */ "Nessuna lettura ancora registrata.",
  /* hist.err */ "Andamento non disponibile.",
  /* hist.gaps */ (n) => `${n} ${n === 1 ? "intervallo" : "intervalli"} senza dati — non misurato`,
  /* hist.nm */ "non misurato",
  /* hist.rel */ (h) => `${h} h fa`,
  /* hist.held */ "unità esterna a riposo",
  /* hist.heldnote */ (h) => `${h} h a riposo — non misurato`,
  /* hist.aria */ (l) => `${l} — andamento su 24 ore. I tasti freccia leggono i singoli campioni.`,
  /* hist.aria_pinned */ (l, r) => `${l} — andamento su 24 ore. Lettura fissata: ${r}. Toccare di nuovo per cancellarla.`,
  /* hist.pin_hint */ "toccare per fissare",
  /* hist.duration_min */ (m) => `${m} min`,
  /* hist.duration_h */ (h) => `${h} h`,
  /* hist.duration_hm */ (h, m) => `${h} h ${m} min`,
  /* hist.duration_sec */ (s) => `${s} s`,
  /* hist.state_phase_run */ (state, when, d) => `${state}\n${when} · circa ${d}`,
  /* hist.state_active */ "Attivo",
  /* hist.state_off */ "Spento",
  /* val.since */ (d) => `da ${d}`,
  /* val.since_min */ (d) => `\u2265 ${d}`,
  /* val.since_gap */ (d) => `${d} non osservati`,
  /* hist.modbus_plateau */ (when, d) => `registro invariato ${when} · circa ${d} · età della misura sconosciuta`,
  /* hist.boost_total */ (d) => `Potenziamento · ${d}`,
  /* hist.boost_none */ "Nessun potenziamento nel periodo registrato.",
  /* hist.boost_ago_range */ (a, b) => `${a}–${b} h fa`,
  /* hist.boost_active */ "Potenziamento attivo",
  /* hist.boost_inactive */ "Potenziamento inattivo",
  /* hist.boost_aria */ itAria("dello stato Smart Grid con tutte e quattro le modalità"),
  /* hist.defrost_total */ (d) => `Blocchi di 5 min con sbrinamento · ${d}`,
  /* hist.defrost_none */ "Nessun ciclo di sbrinamento osservato nel periodo registrato.",
  /* hist.defrost_active */ "Sbrinamento",
  /* hist.defrost_inactive */ "Nessuno sbrinamento",
  /* hist.defrost_aria */ itAria("dello sbrinamento"),
  /* hist.quiet_total */ (d) => `Silenzioso · ${d}`,
  /* hist.quiet_none */ "Nessun intervallo in modalità silenziosa osservato nel periodo registrato.",
  /* hist.quiet_active */ "Silenzioso attivo",
  /* hist.quiet_inactive */ "Silenzioso inattivo",
  /* hist.quiet_aria */ itAria("della modalità silenziosa"),
  /* hist.heater_total */ (d) => `Resistenza · ${d}`,
  /* hist.heater_none */ "Nessun uso del riscaldatore del serbatoio osservato nel periodo registrato.",
  /* hist.heater_active */ "Resistenza attiva",
  /* hist.heater_inactive */ "Resistenza inattiva",
  /* hist.heater_aria */ itAria("del riscaldatore del serbatoio"),
  /* hist.preheat_total */ (d) => `Preriscaldo · ${d}`,
  /* hist.preheat_none */ "Nessun intervallo di preriscaldamento del serbatoio osservato nel periodo registrato.",
  /* hist.preheat_active */ "Preriscaldo attivo",
  /* hist.preheat_inactive */ "Preriscaldo inattivo",
  /* hist.preheat_aria */ itAria("del preriscaldamento serbatoio X10A"),
  /* hist.disinfection_total */ (d) => `Disinfezione · ${d}`,
  /* hist.disinfection_none */ "Nessuna operazione di disinfezione osservata nel periodo registrato.",
  /* hist.disinfection_active */ "Disinfezione attiva",
  /* hist.disinfection_inactive */ "Disinfezione inattiva",
  /* hist.disinfection_aria */ itAria("della disinfezione HomeHub"),
  /* hist.buh_total */ (d) => `Ausiliario · ${d}`,
  /* hist.buh_none */ "Nessun uso del riscaldatore ausiliario osservato nel periodo registrato.",
  /* hist.buh_active */ "Ausiliario attivo",
  /* hist.buh_inactive */ "Ausiliario inattivo",
  /* hist.buh_step1 */ "Stadio 1",
  /* hist.buh_step2 */ "Stadio 2",
  /* hist.buh_aria */ itAria("del riscaldatore ausiliario"),
  /* hist.valve_dhw_total */ (d) => `ACS · ${d}`,
  /* hist.valve_space_total */ (d) => `Ambienti · ${d}`,
  /* hist.valve_none */ "Nessuna posizione ACS nel periodo registrato.",
  /* hist.valve_dhw */ "ACS",
  /* hist.valve_space */ "Ambienti",
  /* hist.valve_aria */ itAria("della valvola a 3 vie"),
  /* hist.circ_total */ (d) => `Pompa · ${d}`,
  /* hist.circ_none */ "Nessun funzionamento della pompa osservato nel periodo registrato.",
  /* hist.circ_on */ "In funzione",
  /* hist.circ_off */ "Arrestata",
  /* hist.circ_unavailable */ "Non disponibile",
  /* hist.circ_gaps */ (n) => `${n} ${n === 1 ? "intervallo non disponibile" : "intervalli non disponibili"}`,
  /* hist.circ_aria */ itAria("della pompa di circolazione"),
  /* hist.valve2_on_total */ (d) => `2WV attiva · ${d}`,
  /* hist.valve2_off_total */ (d) => `2WV inattiva · ${d}`,
  /* hist.valve2_on */ "2WV attiva",
  /* hist.valve2_off */ "2WV inattiva",
  /* hist.valve2_none */ "Nessuno stato attivo registrato per l'uscita della valvola a 2 vie nel periodo selezionato.",
  /* hist.valve2_aria */ itAria("dell'uscita della valvola a 2 vie"),
  /* hist.flow_switch_total */ (d) => `Flussostato attivo · ${d}`,
  /* hist.flow_switch_on */ "Flussostato attivo",
  /* hist.flow_switch_off */ "Flussostato inattivo",
  /* hist.flow_switch_none */ "Nessuno stato attivo registrato per questo segnale X10A nel periodo selezionato.",
  /* hist.flow_switch_aria */ itAria("del flussostato dell'acqua"),
  /* hist.comp_total */ (d, n) => `Compressore · ${d} · ${n} ${n === 1 ? "fase" : "fasi"}`,
  /* hist.comp_none */ "Nessun funzionamento del compressore rilevato nel periodo registrato.",
  /* hist.comp_active */ "Compressore attivo",
  /* hist.comp_inactive */ "Compressore fermo",
  /* hist.comp_aria */ itAria("del compressore HomeHub"),
  /* hist.mb_defrost_total */ (d) => `Sbrinamento / riavvio · ${d}`,
  /* hist.mb_defrost_none */ "Nessuna fase di sbrinamento o riavvio rilevata nel periodo registrato.",
  /* hist.mb_defrost_active */ "Sbrinamento / riavvio",
  /* hist.mb_defrost_inactive */ "Normale / fermo",
  /* hist.mb_defrost_aria */ itAria("sbrinamento/riavvio HomeHub"),
  /* hist.pump_total */ (d) => `Pompa · ${d}`,
  /* hist.pump_none */ "Nessun funzionamento della pompa di circolazione rilevato nel periodo registrato.",
  /* hist.pump_active */ "Pompa attiva",
  /* hist.pump_inactive */ "Pompa ferma",
  /* hist.pump_aria */ itAria("della pompa di circolazione HomeHub"),
  /* toast.saved */ "Salvato",
  /* toast.no_changes */ "Nessuna modifica",
  /* toast.reboot */ "Riavvio — riconnessione…",
  /* toast.rebooted */ "Riavviato — riconnettersi al dispositivo",
  /* board.draft_stale */ "Le impostazioni della scheda sono cambiate. Riapri l’editor prima di salvare.",
  /* toast.busy_retry */ "Dispositivo occupato — riprovare tra poco",
  /* toast.unreachable */ "Impossibile raggiungere il dispositivo",
  /* toast.rejected */ "Rifiutato",
  /* toast.applying */ "Applicazione dell'ultima modifica ancora in corso…",
  /* toast.check_wifi */ "Controllare le impostazioni WiFi",
  /* toast.check_broker */ "Controllare l'indirizzo del broker",
  /* toast.check_syslog_port */ "Controllare la porta Syslog",
  /* toast.verifying_mqtt */ "Verifica della connessione MQTT…",
  /* toast.saving_syslog */ "Salvataggio delle impostazioni Syslog…",
  /* toast.saving_ntp */ "Salvataggio delle impostazioni NTP…",
  /* toast.trying_pins */ "Prova dei pin…",
  /* toast.saving_board */ "Salvataggio dell'hardware della scheda…",
  /* ota.uptodate */ "aggiornato",
  /* ota.check_failed */ "verifica non riuscita",
  /* ota.starting */ "avvio…",
  /* ota.pct */ (p) => `${p}%`,
  /* ota.rebooting */ "riavvio…",
  /* ota.failed */ "aggiornamento non riuscito",
  /* ota.timeout */ "tempo scaduto",
  /* ota.cancelled */ "annullato",
  /* ota.busy */ "dispositivo occupato",
  /* ota.replaced */ "L’operazione di aggiornamento è cambiata — verifica di nuovo",
  /* ota.unreachable */ "dispositivo non raggiungibile",
  /* ota.active_title */ "Aggiornamento firmware",
  /* ota.active_sub */ (detail) => `Installazione in corso · ${detail}`,
  /* ota.active_sub_cached */ (detail) => `Installazione in corso · ${detail} · ultimo stato ricevuto`,
  /* ota.snapshot_title */ "Aggiornamento firmware",
  /* ota.snapshot_label */ "Stato dei dati",
  /* ota.snapshot_value */ "Istantanea",
  /* ota.snapshot_help */ "Ultimo stato ricevuto prima di questo ricaricamento. I dati in tempo reale possono interrompersi durante l'installazione; le impostazioni restano bloccate fino al riavvio.",
  /* ota.reload_hint */ "installato — ricaricare la pagina",
  /* ota.dialog_title */ "Aggiornamento firmware",
  /* ota.switch_title */ "Cambia versione firmware",
  /* ota.changes_title */ "Modifiche in questo aggiornamento",
  /* ota.no_changes */ "Per questo aggiornamento non è stato fornito alcun changelog.",
  /* ota.install_help */ "Il dispositivo scarica e installa l’immagine firmata, quindi si riavvia. Se il nuovo firmware non riesce a collegarsi, il dispositivo ripristina automaticamente la build attuale.",
  /* ota.switch_help */ "Questa build è precedente perché è selezionato un altro canale di aggiornamento. La firma viene verificata prima dell’installazione. Se non riesce a collegarsi, il dispositivo ripristina automaticamente la build attuale.",
  /* ota.install */ "Installa aggiornamento",
  /* ota.switch */ "Installa build precedente",
  /* aria.ota */ "Verifica la disponibilità di aggiornamenti firmware",
  /* ota.title_check */ "Toccare per verificare gli aggiornamenti firmware",
  /* ota.title_avail */ (v) => `Aggiornamento v${v} disponibile — toccare per installare`,
  /* mq.err_format */ "Inserire host:porta — ad es. 192.168.1.10:1883 — oppure mqtts://host:8883 per TLS",
  /* sl.err_port */ "La porta deve essere un numero intero da 1 a 65535 (ad es. logs.example.com:514).",
  /* btn.saving */ "Salvataggio…",
  /* btn.verifying */ "Verifica…",
  /* btn.save */ "Salva",
  /* btn.cancel */ "Annulla",
  /* btn.close */ "Chiudi",
  /* schem.card_aria */ "Schema in tempo reale del sistema: unità esterna, circuito frigorifero, scambiatore a piastre, circuito idraulico con riscaldatore ausiliario e valvola a 3 vie, serbatoio ACS e circuito ambienti",
  /* schem.group_aria */ "Schema in tempo reale — seleziona un valore o componente per una spiegazione",
  /* schem.outdoor_unit */ "UNITÀ ESTERNA",
  /* schem.defrost_pill */ "sbrinamento",
  /* schem.outdoor */ "Esterno",
  /* insp.close */ "Chiudi",
  /* schem.defrost_transfer */ "Durante uno sbrinamento confermato, il calore può passare dall’acqua al refrigerante. Le tubazioni indicano questa direzione solo se la portata e le temperature attuali la confermano.",
  /* schem.leaving_water */ "R1T",
  /* schem.dhw_tank */ "SERBATOIO ACS",
  /* schem.set */ "obiettivo",
  /* schem.bsh_label */ "Resistenza",
  /* schem.space_circuit */ "AMBIENTI",
  /* schem.heating */ "RISCALDAMENTO",
  /* schem.cooling */ "RAFFRESCAMENTO",
  /* schem.pump */ "POMPA",
  /* schem.return */ "R4T",
  /* schem.room */ "Ambiente",
  /* schem.flow_rate */ "portata",
  /* schem.water_press */ "pressione",
  /* schem.r2t */ "R2T",
  /* schem.r3t */ "R3T",
  /* schem.flow_switch */ "FLUSSOST.",
  /* schem.valve2 */ "2WV",
  /* wifi.title */ "Configurazione WiFi",
  /* wifi.ssid */ "Rete WiFi (SSID)",
  /* wifi.pass */ "Password WiFi",
  /* wifi.err_ssid */ "L'SSID deve contenere da 1 a 32 byte UTF-8",
  /* wifi.err_pass */ "La password deve essere vuota (rete aperta) oppure contenere da 8 a 63 byte UTF-8",
  /* wifi.hint */ "Inserire il nome della rete WiFi. Se il dispositivo non riesce a connettersi, ripristina automaticamente le impostazioni WiFi precedenti.",
  /* mqtt.title */ "Broker MQTT",
  /* mqtt.hostport */ "Host : porta",
  /* mqtt.user */ "Nome utente · facoltativo",
  /* mqtt.pass */ "Password · facoltativa",
  /* mqtt.clear */ "Rimuovi le credenziali memorizzate — connetti in modo anonimo",
  /* mqtt.hint */ "Nome utente o password richiedono una connessione TLS crittografata (mqtts://, ad esempio mqtts://host:8883). Lasciare vuoto l'host per disattivare MQTT.",
  /* mqtt.base */ "Topic di base",
  /* mqtt.base_hint */ "Un topic di base per ogni dispositivo. Una seconda scheda su questo broker deve averne uno proprio, altrimenti le due condividono topic, metriche e dispositivo Home Assistant. Modificarlo rinomina questa installazione in Home Assistant e lascia sul broker i vecchi topic retained.",
  /* err.mqtt_base_too_long */ "Il topic di base è troppo lungo.",
  /* err.mqtt_base_wildcard */ "Un topic di base non può contenere + o # — sono caratteri jolly di sottoscrizione e il broker rifiuta di pubblicarvi.",
  /* err.mqtt_base_reserved */ "Un topic di base non può iniziare con $ — quella gerarchia appartiene al broker.",
  /* err.mqtt_base_slash */ "Un topic di base non può iniziare o terminare con una barra.",
  /* err.mqtt_base_control */ "Un topic di base non può contenere caratteri di controllo.",
  /* err.mqtt_base_space */ "Un topic di base non può contenere spazi.",
  /* err.mqtt_base_empty_segment */ "Un topic di base non può contenere un segmento vuoto (//).",
  /* err.mqtt_base_not_sluggable */ "Un topic di base deve contenere almeno una lettera o una cifra — diventa l'id dispositivo di questa installazione in Home Assistant; senza, due dispositivi entrerebbero in conflitto.",
  /* mqtt.err.waiting_x10a */ "Nessuna risposta dalla pompa di calore su X10A — controllare cablaggio, GND e pin RX/TX.",
  /* mqtt.err.task_alloc */ "Impossibile avviare il processo MQTT — riavviare il dispositivo e controllare la diagnostica.",
  /* mqtt.err.transport */ "Connessione TLS/TCP al broker non riuscita.",
  /* mqtt.err.refused */ "Il broker ha rifiutato la connessione — controllare nome utente e password.",
  /* mqtt.err.connection */ "Connessione al broker MQTT non riuscita.",
  /* dyn.state_gate */ "Stato dell'impianto sconosciuto",
  /* dyn.state_mode */ "Modalità riscaldamento/raffrescamento sconosciuta",
  /* env.title */ "Sensore esterno",
  /* env.card */ "Clima esterno",
  /* env.none */ "Nessun sensore",
  /* env.temperature */ "Temperatura",
  /* env.humidity */ "Umidità",
  /* env.pressure */ "Pressione atmosferica",
  /* env.sensor_state */ "Sensore",
  /* env.live */ "In tempo reale",
  /* env.collecting */ "Raccolta…",
  /* env.history_title */ "Misure ENV III",
  /* env.history_help */ "Temperatura, umidità e pressione atmosferica vengono conservate sull'ESP32 come andamenti mobili di 24 ore a intervalli di cinque minuti.",
  /* env.history_scales */ "scale separate",
  /* env.unavailable */ "Sensore non disponibile",
  /* env.err_pins */ "SDA e SCL devono essere pin validi e diversi",
  /* env.saving */ "Salvataggio della configurazione del sensore esterno…",
  /* env.checking */ "Verifica di ENV III…",
  /* env.err_not_reachable */ "ENV III non è attualmente raggiungibile su questi pin SDA/SCL.",
  /* env.err_sht30 */ "Il sensore di temperatura/umidità ENV III non è raggiungibile su questi pin.",
  /* env.err_qmp6988 */ "Il sensore di pressione ENV III non è raggiungibile su questi pin.",
  /* env.err_disable_first */ "Selezionare Nessun sensore e salvare prima di modificare i pin SDA/SCL.",
  /* env.pins_hint */ "SDA = dati (filo Grove giallo); SCL = clock (filo Grove bianco). Se i due GPIO selezionati sono invertiti, il firmware verifica l'ordine opposto e salva automaticamente l'assegnazione funzionante.",
  /* env.atoms3_header_hint */ "AtomS3 Lite: usare due dei pin proposti — il connettore del case porta GPIO5–GPIO8 e GPIO38. La porta Grove (GPIO2/1) compare solo quando il collegamento X10A non la utilizza: uno stesso contatto non può gestire sia il collegamento seriale sia il bus I2C. GPIO39 non è disponibile per ENV III.",
  /* circ.title */ "Sorgente della pompa di circolazione",
  /* circ.row */ "Pompa di circolazione ACS",
  /* circ.default_name */ "Pompa di circolazione",
  /* circ.name */ "Nome",
  /* circ.topic */ "Topic MQTT",
  /* circ.power_path */ "Percorso JSON potenza",
  /* circ.time_path */ "Percorso JSON data/ora",
  /* circ.power_help */ "Potenza attiva effettiva in watt; l'uscita del relè non viene utilizzata.",
  /* circ.time_help */ "Ora della misura come RFC3339 o secondi Unix.",
  /* circ.on_threshold */ "Accendi da · W",
  /* circ.off_threshold */ "Spegni fino a · W",
  /* circ.max_age */ "Età massima · secondi",
  /* circ.confirm */ "Conferma · secondi",
  /* circ.hint */ "Sola lettura. Il salvataggio verifica prima un valore MQTT recente e non aziona mai la presa.",
  /* circ.settings_help */ "La scheda mette in relazione la potenza effettiva della pompa con finestre pulite di un'ora di raffreddamento del serbatoio. Osserva soltanto e non aziona mai la presa.",
  /* circ.not_configured */ "Non configurata",
  /* circ.unavailable */ "Non disponibile",
  /* circ.broker_off */ "Nessun broker MQTT",
  /* circ.running */ "In funzione",
  /* circ.stopped */ "Arrestata",
  /* circ.checking */ "Verifica",
  /* circ.stale */ "Obsoleta",
  /* circ.waiting */ "In attesa di un messaggio",
  /* circ.detail.source */ "Sorgente",
  /* circ.detail.power */ "Potenza attiva",
  /* circ.detail.state */ "Stato rilevato",
  /* circ.detail.age */ "Età della misura",
  /* circ.delete */ "Elimina",
  /* circ.deleting */ "Eliminazione…",
  /* circ.deleted */ "Sorgente della pompa di circolazione eliminata",
  /* circ.saved */ "Sorgente della pompa di circolazione salvata",
  /* circ.test_failed */ "Nessun valore di potenza della pompa leggibile e recente ricevuto",
  /* circ.err_topic */ "Inserire un topic MQTT esatto senza caratteri jolly + o #",
  /* circ.err_power_path */ "Inserire il percorso JSON della potenza attiva, ad esempio apower",
  /* circ.err_time_path */ "Inserire il percorso JSON della data/ora, ad esempio aenergy.minute_ts",
  /* circ.err_max_age */ "L'età massima deve essere un numero intero tra 10 e 3600 secondi",
  /* circ.err_confirm */ "La conferma deve essere un numero intero tra 1 e 600 secondi",
  /* circ.err_threshold */ "Le soglie di potenza possono avere al massimo una cifra decimale",
  /* circ.err_order */ "La soglia di accensione deve superare quella di spegnimento",
  /* syslog.title */ "Server Syslog",
  /* syslog.hostport */ "Host : porta",
  /* syslog.hint */ "Inserire il server Syslog come nome host o indirizzo IP più porta. Lasciare vuoto il campo per disattivare Syslog.",
  /* ntp.title */ "Server NTP",
  /* ntp.server */ "Server",
  /* ntp.hint */ "Inserire il nome host o l'indirizzo IP del server dell'ora. Lasciare vuoto il campo per usare il valore predefinito del firmware.",
  /* homehub.title */ "Modbus",
  /* homehub.host */ "Host · IP o nome .local",
  /* homehub.port */ "Porta",
  /* homehub.unit */ "ID unità",
  /* homehub.hint */ "Un firmware appena installato esegue automaticamente una ricerca una volta al primo avvio in rete e salva il risultato. La ricerca può essere avviata anche manualmente qui. Salvare il risultato o inserire manualmente un indirizzo. Salvando un indirizzo vuoto si disattiva HomeHub in modo permanente: nessuna futura ricerca automatica, nessuna richiesta Modbus e nessuna diagnosi dipendente. La porta predefinita è 502, l'ID unità 1. Questa finestra configura soltanto la sorgente dati; non consente alcun controllo della pompa di calore.",
  /* hh.search */ "Cerca",
  /* hh.searching */ "Ricerca…",
  /* hh.found */ (host) => `HomeHub trovato: ${host}`,
  /* hh.not_found */ "Nessun HomeHub trovato — inserire manualmente l'indirizzo.",
  /* hh.saved */ "Impostazioni Modbus salvate",
  /* hh.err_port */ "La porta deve essere compresa tra 1 e 65535",
  /* hh.err_unit */ "L'ID unità deve essere compreso tra 1 e 247",
  /* board.title */ "Hardware della scheda",
  /* board.ledtype */ "LED di stato",
  /* board.none */ "Nessuno",
  /* board.reset_section */ "Pulsante di reset",
  /* board.env3_section */ "ENV III · Sensore esterno",
  /* board.preset */ "Scheda",
  /* board.preset_custom */ "Personalizzata",
  /* board.not_selected */ "Non selezionata",
  /* board.led_gpio */ "LED semplice (GPIO)",
  /* board.led_ws2812 */ "RGB indirizzabile (WS2812)",
  /* board.ledpin */ "Pin LED",
  /* board.btnpin */ "Pin pulsante di reset",
  /* board.ledlegend_rgb */ "Colori e sequenze di lampeggio del LED",
  /* board.ledlegend_gpio */ "Sequenze di lampeggio del LED",
  /* board.led_rgb_off */ "Spento — nessuna rete attiva.",
  /* board.led_rgb_setup */ "Blu, lampeggio lento — portale di configurazione attivo.",
  /* board.led_rgb_connecting */ "Giallo, lampeggio rapido — connessione alla rete.",
  /* board.led_rgb_healthy */ "Verde, fisso — X10A e, se configurato, MQTT connessi.",
  /* board.led_rgb_bus_down */ "Rosso, doppio lampeggio — X10A scollegato o modalità di ripristino.",
  /* board.led_rgb_mqtt_down */ "Arancione, lampeggiante — X10A connesso, MQTT disconnesso.",
  /* board.led_rgb_wipe_armed */ "Rosso, lampeggio molto rapido — cancellazione predisposta; rilasciare per annullare.",
  /* board.led_rgb_wiping */ "Bianco, fisso — ripristino/cancellazione in corso; non scollegare l'alimentazione.",
  /* board.led_gpio_off */ "Spento — nessuna rete attiva.",
  /* board.led_gpio_setup */ "Lampeggio lento — portale di configurazione attivo.",
  /* board.led_gpio_connecting */ "Lampeggio rapido — connessione alla rete.",
  /* board.led_gpio_healthy */ "Fisso — X10A e, se configurato, MQTT connessi.",
  /* board.led_gpio_bus_down */ "Doppio lampeggio — X10A scollegato o modalità di ripristino.",
  /* board.led_gpio_mqtt_down */ "Lampeggio a velocità media — X10A connesso, MQTT disconnesso.",
  /* board.led_gpio_wipe_armed */ "Lampeggio molto rapido — cancellazione predisposta; rilasciare per annullare.",
  /* board.led_gpio_wiping */ "Fisso dopo un lampeggio rapido — ripristino/cancellazione in corso; non scollegare l'alimentazione.",
  /* board.ledinv */ "Attivo basso (il LED si accende quando il pin è portato a LOW)",
  /* board.btninv */ "Attivo basso (il pulsante collega il pin a GND)",
  /* board.hint */ "Per ripristinare le impostazioni di fabbrica, tenere premuto il pulsante per 5 s. Se il registro della cronologia non è pronto, il ripristino non cancella nulla. Cancella le impostazioni Wi-Fi e le altre impostazioni, la cronologia registrata, le durate degli stati, il dump grezzo di memoria dopo un arresto anomalo e il registro salvato per la pulizia MQTT. Le impostazioni di scheda, LED e pulsante vengono conservate se possibile. Se una cancellazione non riesce, una parte dei dati potrebbe essere già stata cancellata. Il dispositivo si riavvia solo se tutte le cancellazioni riescono. Se il ripristino non si avvia o non termina, consultare /diag. Se non è collegato alcun pulsante, scegliere “Nessuno”.",
  /* card.hardware */ "Hardware",
  /* card.hw_led */ (pin, kind) => `GPIO${pin} · ${kind}`,
  /* card.hw_btn */ (pin) => `GPIO${pin}`,
  /* card.hw_board_m5stack */ "M5Stack AtomS3 Lite è una scheda ESP32-S3 compatta con LED di stato RGB WS2812 integrato.",
  /* card.hw_board_seeed */ "Seeed XIAO ESP32-S3 è una scheda ESP32-S3 compatta di Seeed Studio.",
  /* card.hw_board_other */ (name) => `Scheda selezionata: ${name}.`,
  /* card.hw_active_low */ "attivo LOW",
  /* card.hw_active_high */ "attivo HIGH",
  /* card.hw_led_detail */ (kind, pin, active) => `${kind} su GPIO${pin}${active ? `, ${active}` : ""}.`,
  /* card.hw_led_disabled */ "Non configurato.",
  /* card.hw_btn_detail */ (pin, active) => `GPIO${pin}, ${active}.`,
  /* card.hw_btn_disabled */ "Non configurato.",
  /* card.hw_env_detail */ (sda, scl) => `SDA su GPIO${sda}, SCL su GPIO${scl}.`,
  /* card.hw_env_disabled */ "Non configurato.",
  /* card.firmware */ "Versione",
  /* card.channel */ "Canale di aggiornamento",
  /* card.firmware_help */ "La versione attualmente in esecuzione sull'ESP32. Toccare il valore per cercare un'immagine firmware firmata nel canale di aggiornamento selezionato.",
  /* card.channel_help */ "Stabile segue le versioni pubblicate manualmente. Sviluppo segue l'ultima integrazione rilevante per il firmware. Cambiando canale, quel flusso viene controllato immediatamente.",
  /* chan.release */ "Stabile",
  /* chan.dev */ "Sviluppo",
  /* chan.saved */ (c) => `Canale di aggiornamento: ${c}`,
  /* card.proto_title */ "Protocollo",
  /* card.fw_title */ "Firmware",
  /* settings.diagnostics */ "Diagnostica impianto",
  /* card.language */ "Lingua",
  /* card.language_help */ "Browser usa la preferenza linguistica del browser. Scegliendo una lingua si memorizza una lingua fissa per l'interfaccia dell'intero dispositivo.",
  /* card.diagnostics */ "Diagnostica impianto",
  /* card.diagnostics_help */ "Abilita il controllo dell'impianto su 24 ore e il monitoraggio facoltativo della potenza della pompa di circolazione.",
  /* diagnostics.off */ "Disattivata",
  /* diagnostics.saved_on */ "Diagnostica impianto attivata — la raccolta inizia ora",
  /* diagnostics.saved_off */ "Diagnostica impianto disattivata — raccolta interrotta",
  /* probe.toggle */ "Diagnostica del protocollo",
  /* probe.intro */ "Lettura diretta di una pagina di registri X10A con valutazione facoltativa del convertitore.",
  /* probe.request */ "Richiesta",
  /* probe.register */ "Registro",
  /* probe.manual */ "Inserimento manuale",
  /* probe.page */ "Pagina registri",
  /* probe.offset */ "Offset nel payload",
  /* probe.size */ "Larghezza campo",
  /* probe.byte */ "byte",
  /* probe.bytes */ "byte",
  /* probe.converter */ "Convertitore",
  /* probe.page_help */ "Esadecimale o decimale · 0…255",
  /* probe.offset_help */ "Indice nel payload · 0…31",
  /* probe.size_help */ "Byte da decodificare",
  /* probe.converter_auto */ "Automatico",
  /* probe.converter_auto_help */ size=>`Prova tutti i convertitori implementati per ${size} byte.`,
  /* probe.conv_raw_byte */ "byte grezzo · 0…255",
  /* probe.conv_unsigned_byte */ "byte senza segno",
  /* probe.conv_tenth_byte */ "byte grezzo × 0,1",
  /* probe.conv_unsigned_half_byte */ "byte senza segno × 0,5",
  /* probe.conv_signed_raw_le */ "intero con segno · little-endian",
  /* probe.conv_signed_raw_be */ "intero con segno · big-endian",
  /* probe.conv_signed_256_le */ "con segno ÷ 256 · little-endian",
  /* probe.conv_signed_256_be */ "con segno ÷ 256 · big-endian",
  /* probe.conv_signed_tenth_le */ "con segno × 0,1 · little-endian",
  /* probe.conv_signed_tenth_be */ "con segno × 0,1 · big-endian",
  /* probe.conv_signed_tenth_nodata_le */ "con segno × 0,1 · little-endian · 0x8000 = nessun dato",
  /* probe.conv_signed_tenth_nodata_be */ "con segno × 0,1 · big-endian · 0x8000 = nessun dato",
  /* probe.conv_signed_128_le */ "con segno ÷ 256 × 2 · little-endian",
  /* probe.conv_signed_128_be */ "con segno ÷ 256 × 2 · big-endian",
  /* probe.conv_signed_half_be */ "con segno × 0,5 · big-endian",
  /* probe.conv_signed_hundredth_be */ "con segno × 0,01 · big-endian",
  /* probe.conv_unsigned_raw_le */ "intero senza segno · little-endian",
  /* probe.conv_unsigned_raw_be */ "intero senza segno · big-endian",
  /* probe.conv_unsigned_half_be */ "senza segno × 0,5 · big-endian",
  /* probe.conv_saturation */ "pressione → temperatura di saturazione",
  /* probe.conv_raw_fan */ "byte grezzo / livello ventilatore",
  /* probe.conv_capacity */ "codice capacità unità interna",
  /* probe.conv_eeprom_digit */ "cifra EEPROM grezza",
  /* probe.conv_eeprom_pair */ "coppia di cifre EEPROM grezze",
  /* probe.conv_bits_high */ "bit 4–6 · contatore a 3 bit",
  /* probe.conv_bits_low */ "bit 0–2 · contatore a 3 bit",
  /* probe.conv_operation_mode */ "modalità di funzionamento",
  /* probe.conv_error_class */ "classe errore",
  /* probe.conv_error_code */ "codice errore Daikin",
  /* probe.conv_indoor_mode */ "modalità unità interna · nibble alto",
  /* probe.conv_hybrid_mode */ "modalità ibrida",
  /* probe.conv_bit */ bit=>`bit ${bit} · 0 o 1`,
  /* probe.conv_unknown */ "convertitore sconosciuto",
  /* probe.send */ "Leggi registro",
  /* probe.querying */ "Interrogazione…",
  /* probe.action_note */ "Una richiesta per ciclo di polling. Bloccata durante l’OTA.",
  /* probe.catalog_loading */ "Caricamento profilo attivo…",
  /* probe.catalog_empty */ "Nessuna definizione di registro disponibile.",
  /* probe.catalog_error */ "Impossibile caricare i registri del profilo.",
  /* probe.catalog_profile */ profile=>`Profilo: ${profile}`,
  /* probe.catalog_fallback */ (definition,profile)=>`main/def: ${definition} · profilo: ${profile}`,
  /* probe.response */ "Risposta",
  /* probe.frame */ "Frame",
  /* probe.payload */ "Payload",
  /* probe.slice */ "Byte selezionati",
  /* probe.interpretation */ "Interpretazione",
  /* probe.response_for */ reg=>`Risposta dal registro ${reg}`,
  /* probe.payload_marked */ "Payload · byte selezionati evidenziati",
  /* probe.slice_note */ (offset,size,slice)=>`Offset ${offset} · ${size} byte · 0x${String(slice).replace(/\s+/g,"")}`,
  /* probe.full_frame */ "Frame completo",
  /* probe.decode_value */ "Risultato del convertitore",
  /* probe.no_decodes */ "Nessun risultato del convertitore.",
  /* probe.refused */ "Valore scartato",
  /* probe.unimplemented */ "Non implementato",
  /* probe.aliases */ "anche",
  /* probe.invalid */ "Controlla pagina, offset, larghezza campo e convertitore.",
  /* probe.failed */ "Richiesta non riuscita.",
  /* probe.status_ok */ "Risposta valida",
  /* probe.status_busy */ "Occupato",
  /* probe.status_no_link */ "Nessun collegamento X10A",
  /* probe.status_timeout */ "Tempo scaduto",
  /* probe.status_no_reply */ "Nessuna risposta",
  /* probe.status_rejected */ "Rifiutato",
  /* probe.status_bad_crc */ "Checksum errato",
  /* probe.status_unexpected_reply */ "Risposta inattesa",
  /* probe.status_invalid_length */ "Lunghezza non valida",
  /* probe.status_short_reply */ "Risposta parziale",
  /* probe.status_out_of_bounds */ "Fuori dal payload",
  /* probe.status_error */ "Errore",
  /* probe.transport_ok */ "Frame completo e valido.",
  /* probe.transport_busy */ "È attiva un’altra richiesta di registro.",
  /* probe.transport_no_link */ "Il collegamento X10A non è disponibile.",
  /* probe.transport_timeout */ "Il task di polling non ha eseguito la richiesta in tempo.",
  /* probe.transport_no_reply */ "Nessun byte di risposta ricevuto.",
  /* probe.transport_rejected */ "L’unità ha rifiutato questa pagina di registri.",
  /* probe.transport_bad_crc */ "Risposta ricevuta; checksum non valido.",
  /* probe.transport_unexpected_reply */ "La risposta appartiene a un’altra pagina di registri.",
  /* probe.transport_invalid_length */ "La risposta dichiara una lunghezza frame non valida.",
  /* probe.transport_short_reply */ "È stata ricevuta solo una parte della risposta.",
  /* probe.transport_out_of_bounds */ "I byte richiesti sono fuori da questo payload.",
  /* probe.transport_error */ "Richiesta non riuscita.",
  /* lang.auto */ "Browser",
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
  /* lang.saved */ "Lingua salvata",
  /* check.detail.source_stale_modbus */ "Nessuna lettura Modbus recente; stato attuale sconosciuto. Storia conservata.",
  /* mb.flow_scale_help */ "Scala /100 non confermata (verifica/ripiego); confrontare L/min con il display. Esclusa da moto, ΔT, potenza e verifica 24 h.",
  /* mb.comp_starts.title */ "Avvii del compressore osservati da Modbus",
  /* mb.comp_starts.counts */ (s, d) => `${s} sessione · ${d} (24 h)`,
  /* mb.comp_starts.coverage */ (o, g, c) => `${o} osservati · ${g} ${g === 1 ? "lacuna" : "lacune"} · sondaggio ${c} s (cicli più brevi possono sfuggire; non è un totale unità)`,
  /* mb.comp_starts.paused */ "continuità in pausa",
  /* mb.comp_starts.waiting */ "In attesa di letture continue dall’ingresso 31 (non è un totale unità)",
  /* hist.modbus_flow_unverified */ "Scala Modbus /100 non verificata (verifica/ripiego); confrontare con l'unità.",
  /* wf.label */ "Fattore di prestazione",
  /* wf.state.unsupported */ "Non supportato",
  /* wf.state.collecting */ "Raccolta",
  /* wf.state.standby */ "In attesa",
  /* wf.verdict.cheaper */ "più economico del gas",
  /* wf.verdict.similar */ "come il gas",
  /* wf.verdict.more_expensive */ "più caro del gas",
  /* wf.verdict.limited */ "limitato",
  /* wf.verdict.measured */ "misurato",
  /* wf.verdict.partial */ "provvisorio",
  /* wf.aria.estimate */ (v) => `stimato ${v}`,
  /* wf.kpi.breakeven */ (be) => `Pareggio ${be}`,
  /* wf.kpi.hp_cost */ "Pompa di calore",
  /* wf.kpi.gas_cost */ "Gas · 88%",
  /* wf.kpi.delta */ "Differenza",
  /* wf.kpi.energy */ "Calore 24 h",
  /* wf.kpi.heat_elec */ (e) => `el. ${e} kWh`,
  /* wf.scope.est */ "stima",
  /* wf.scope.comp */ "solo comp.",
  /* wf.scale.label */ "Pareggio",
  /* wf.scale.band */ (p) => `±${p}%`,
  /* wf.scale.cheaper */ "Più conveniente →",
  /* wf.scale.expensive */ "← Più caro",
  /* wf.desc.collecting */ (o) => `Primo valore dopo 2 h · finora ${o}`,
  /* wf.desc.standby */ (o) => `Troppo poco esercizio per un valore · ${o}`,
  /* wf.desc.unsupported */ "Mancano dati di portata, temperatura o elettrici.",
  /* wf.banner.stale */ "Segnale sorgente non aggiornato — calcolo in pausa.",
  /* wf.banner.buh_limited */ "Resistenza attiva fuori dalla misura elettrica — dato limitato.",
  /* wf.banner.buh_unpaired */ "Resistenza attiva senza sensore in uscita — esclusa.",
  /* wf.banner.bsh_excluded */ (d) => `Resistenza accumulo ${d} esclusa.`,
  /* wf.banner.ct_unwired */ "Pinza rete a 0 A — usato solo compressore.",
  /* wf.ctx.window */ "Periodo",
  /* wf.ctx.power */ "Misura el.",
  /* wf.ctx.outdoor */ "Esterno",
  /* wf.ctx.outdoor_range */ (avg, min) => `media ${avg} °C · min ${min} °C`,
  /* wf.ctx.defrost */ "Sbrinamento",
  /* wf.ctx.buh */ "Resistenza",
  /* wf.ctx.buh_inc */ (d) => `${d} · inclusa`,
  /* wf.ctx.cooling */ "Raffrescamento",
  /* wf.ctx.excluded */ (d) => `${d} escluso`,
  /* wf.src.x10a_ct */ "Pinza · unità completa",
  /* wf.src.x10a_inv */ "Inverter · solo comp.",
  /* wf.foot.base */ "24 h riscaldamento e ACS · acqua pura · stima.",
  /* wf.foot.gas */ "24 h riscaldamento e ACS · acqua pura · caldaia condensazione 88%, quote fisse escluse · stima.",
  /* wf.routes.title */ "Ripartizione",
  /* wf.route.space */ "Riscaldamento",
  /* wf.route.dhw */ "Acqua calda",
  /* wf.route.defrost */ "Sbrinamento",
  /* wf.route.idle */ "Fermo",
  /* wf.route.idle_unknown */ (d) => `${d} · non misurato (inv.)`,
  /* wf.route.idle_note */ "Il sensore inverter non misura standby, pompa o resistenze a compressore fermo.",
  /* wf.lift.title */ "Salto termico & Carnot",
  /* wf.lift.air */ "Aria",
  /* wf.lift.brine */ "Salamoia",
  /* wf.lift.mean */ "Salto medio",
  /* wf.lift.carnot_raw */ "Carnot ideale (0 K / 0 K)",
  /* wf.lift.carnot_hx */ (s, r) => `Carnot Scamb. (${s} / ${r})`,
  /* wf.lift.ratio */ (cop, pct) => `${cop} · ${pct}%`,
  /* wf.foot.carnot */ "L’indice di Carnot è un riferimento fisico del salto termico, non un giudizio universale.",
  /* wf.gas.row */ "Confronto gas",
  /* wf.gas.title */ "Tariffe gas",
  /* wf.not_configured */ "Nessuna tariffa",
  /* wf.gas.detail.elec */ "Elettricità",
  /* wf.gas.detail.gas */ "Gas",
  /* wf.gas.detail.breakeven */ "Pareggio",
  /* wf.gas.settings_help */ "24 h PdC vs caldaia a gas a condensazione moderna fissa (88% Hs, acqua pura 4,186 kJ/(L·K), senza quote fisse).",
  /* wf.gas.elec_price */ "Elettr. / kWh",
  /* wf.gas.gas_price */ "Gas / kWh",
  /* wf.gas.currency */ "Valuta",
  /* wf.gas.preview */ (b) => `Pareggio: ${b} (±20%)`,
  /* wf.gas.preview_empty */ "Inserisci i prezzi per il pareggio.",
  /* wf.gas.hint */ "Caldaia a gas a condensazione moderna fissa (88% Hs) e acqua pura (4,186 kJ/(L·K)), riscaldamento + acqua calda, no fissi. Aggiorna 24 h.",
  /* wf.gas.delete */ "Azzera",
  /* wf.gas.deleting */ "Azzeramento…",
  /* wf.gas.saved */ "Tariffe salvate",
  /* wf.gas.deleted */ "Tariffe azzerate",
  /* wf.gas.err_price */ "0,0001–99,9999.",
  /* wf.gas.err_currency */ "Seleziona una valuta supportata.",
]);
const itSg2 = "Avvio consigliato, lo stato usato da gestori come evcc per il rinforzo. Modalità ACS, 3WV e portata mostrano separatamente se il serbatoio viene davvero caricato.";
const itPth = "× ρ·cp (≈ 4,186 kJ/(l·K)) assumendo acqua. Dipende da portata, sensori e fluido; il glicole cambia il calcolo.";
INSPECT_I18N.it = inspectValues(
  ["Nessuna lettura attuale:", "il compressore è fermo e l’unità esterna aggiorna i propri sensori solo durante il funzionamento. Il valore dell’ultimo ciclo viene nascosto per non mostrarlo come attuale.", "Velocità del compressore non leggibile: i valori dell’unità esterna possono essere dell’ultimo ciclo."],
  [
    ["Modalità di funzionamento", 0, "Modalità dell’unità interna. Da sola non conferma compressore né portata."], // status
    ["Clima esterno", "Clima esterno da ENV III", "Temperatura, umidità e pressione di ENV III; la posizione condiziona la misura esterna."], // env3
    [(d) => d && d.sgSrc === "X10A" ? "Richiesta Smart Grid · X10A" : "Richiesta Smart Grid · Modbus", "Richiesta Smart Grid", (d) => d && d.sgSrc === "X10A"
      ? "Comando esterno indicato dai contatti fisici SG-Ready: Libero, Arresto forzato, Avvio consigliato o Avvio forzato. Non è la modalità caldo/freddo e non dimostra che sia iniziata una carica del serbatoio; un comando inviato in rete può non apparire sui contatti."
      : "Comando esterno letto dal HomeHub: Libero, Arresto forzato, Avvio consigliato o Avvio forzato. Non è la modalità caldo/freddo e non dimostra che sia iniziata una carica del serbatoio.", (d) => !d || d.sgMode == null
      ? "Nessun valore Smart Grid attuale."
      : d.sgMode === 2 && d.sgSrc === "X10A"
      ? `I contatti SG-Ready indicano ${itSg2}`
      : d.sgMode === 2
      ? `HomeHub indica ${itSg2}`
      : d.sgMode === 1 ? "Il gestore energetico segnala «arresto forzato»."
      : d.sgMode === 3 ? "Il gestore energetico segnala «avvio forzato»."
      : "Nessuna richiesta Smart Grid esterna; l’unità funziona autonomamente."], // sgrequest
    ["Unità esterna", 0, "Lato sorgente termica di un impianto aria-acqua. La ventola muove aria sullo scambiatore e il compressore aumenta pressione e temperatura del refrigerante. È uno schema funzionale semplificato; monoblocco, geotermiche e ibride hanno una disposizione diversa.", (d) => d.defrost
      ? "Sbrinamento attivo: il circuito si inverte per sciogliere il ghiaccio sull’evaporatore e preleva brevemente calore dall’acqua."
      : compressorRunning(d)
      ? d.rps != null
        ? `In funzione: compressore a ${fmt0(d.rps)} rps${d.quiet ? ", limitato dalla modalità silenziosa" : ""}.`
        : "In funzione: HomeHub conferma il compressore attivo; velocità e letture dettagliate richiedono X10A."
      : d.ouHeldOver && d.mbFields && d.mbFields.has("out")
      ? "In attesa: compressore fermo. X10A non aggiorna più i sensori esterni; l’aria esterna proviene dal registro Modbus, lo scarico resta «—» e l’età reale della lettura è sconosciuta."
      : "In attesa: compressore fermo, senza trasferimento attivo. I sensori propri dell’unità esterna restano «—» per non ripetere i valori dell’ultimo ciclo."], // ou
    ["Compressore", 0, "Comprime il refrigerante per aumentarne pressione e temperatura. La frequenza in rps indica la velocità, non da sola la potenza termica o elettrica."], // comp
    ["Aria esterna", 0, "Temperatura al sensore esterno. A riposo X10A può trattenerla; viene nascosta o HomeHub è identificato."], // out
    ["Scambiatore esterno · R4T", "Temperatura scambiatore esterno R4T", "Temperatura dello scambiatore esterno. In riscaldamento può scendere sotto zero e ghiacciare; va letta insieme allo stato di sbrinamento."], // ouhx
    ["Alta pressione", 0, "Pressione del lato alta del circuito frigorifero. Il valore può provenire dal trasduttore del compressore in marcia o dal sensore utilizzabile a riposo; non è pressione dell’acqua."], // hp
    ["Temperatura di scarico", 0, "Temperatura del gas all’uscita del compressore. X10A conserva il valore dell’ultimo ciclo a compressore fermo, quindi la lettura attuale viene nascosta a riposo."], // disch
    ["Bassa pressione", 0, "Pressione del refrigerante sul lato bassa del compressore, dopo l’espansione in riscaldamento. Alcuni profili non offrono un trasduttore valido; in tal caso appare «—»."], // lp
    ["Valvola di espansione", 0, "Dosa il refrigerante e ne riduce la pressione. La posizione è espressa in impulsi di comando, non in percentuale né come conferma meccanica dell’apertura."], // eev
    ["Refrigerante lato liquido · R3T", "Temperatura refrigerante lato liquido R3T", "Temperatura del refrigerante sul lato liquido dello scambiatore interno. Non è la temperatura di ritorno dell’acqua."], // r3t
    ["Scambiatore a piastre", 0, "Trasferisce energia tra refrigerante e acqua senza mescolarli. La potenza mostrata è stimata con portata e R1T/R4T; la posizione fisica esatta dei sensori dipende dal modello.", (d) => !compressorRunning(d, 5)
      ? "Nessun trasferimento frigorifero attivo: compressore fermo. La pompa può ridistribuire calore residuo, ma non è potenza di riscaldamento o raffrescamento."
      : d.dtStale ? "Trasferimento all’acqua non calcolabile: pompa e portata non dimostrano movimento nelle piastre."
      : d.pth == null ? "Le letture non permettono di stimare un trasferimento utile nella direzione della modalità selezionata."
      : d.pthKind === "cooling" ? `Circa ${fmt1(d.pth)} kW sottratti all’acqua: ${fmt1(d.flow)} l/min con ΔT ${fmt1(d.dt)} K.`
      : `Circa ${fmt1(d.pth)} kW trasferiti all’acqua: ${fmt1(d.flow)} l/min con ΔT ${fmt1(d.dt)} K.`], // phe
    ["Uscita PHE · prima BUH · R1T", "Uscita acqua PHE prima BUH R1T", "Temperatura dell’acqua in uscita dal PHE prima del riscaldatore ausiliario. Non include il calore elettrico aggiunto dopo dal BUH."], // lwt
    ["Mandata dopo BUH · R2T", "Mandata acqua dopo BUH R2T", "Temperatura acqua misurata dopo BUH. A differenza di R1T può includerne il calore elettrico; la posizione esatta rispetto a pompa e valvole dipende dall’unità idronica."], // r2t
    ["Ingresso PHE · R4T", "Ingresso acqua PHE R4T", "Temperatura dell’acqua che ritorna al PHE. È un sensore interno del circuito idraulico, non un sensore dedicato sugli emettitori dell’edificio."], // rwt
    ["ΔT acqua sul PHE", "Delta T acqua sul PHE", "R1T all’uscita del PHE meno R4T all’ingresso. È calcolato da due sensori; insieme alla portata descrive il trasferimento, ma non misura direttamente mandata e ritorno sugli emettitori.", (d) => d.dtStale ? "Nessun ΔT di lavoro: pompa e portata non dimostrano circolazione. Senza movimento, la differenza tra sensori non è un punto operativo."
      : d.dt == null ? null
      : !compressorRunning(d, 5) ? `${fmt1(d.dt)} K con sola pompa: equalizzazione del calore residuo, non potenza termica.`
      : d.thermalMode === "cool" ? `${fmt1(d.dt)} K. Nel raffrescamento attivo R1T deve essere sotto R4T; la differenza con segno è quindi negativa.`
      : `${fmt1(d.dt)} K. Positivo significa che il PHE cede calore all’acqua.`], // dt
    [(d) => d && d.pthKind === "cooling" ? "Potenza frigorifera stimata" : "Potenza termica stimata", "Potenza termica stimata sul PHE", (d) => d && d.pthKind === "cooling"
      ? `Stima del calore sottratto: portata/60 × (R4T−R1T) ${itPth} Mostrata solo con compressore in marcia e differenza nella direzione di raffrescamento.`
      : `Stima del calore ceduto: portata/60 × (R1T−R4T) ${itPth} BUH è dopo R1T e resta fuori dal valore.`, (d) => d.dtStale ? d.bsh === true
      ? "Nessun trasferimento calcolabile sul PHE perché la circolazione non è dimostrata. La resistenza interna può ancora scaldare il serbatoio, ma il suo calore non attraversa R1T/R4T e questo bus non può quantificarlo."
      : "Nessuna potenza calcolabile perché non è dimostrato movimento d’acqua sul PHE. Manca un punto operativo; non significa 0 kW."
      : d.pth == null ? null
      : d.pthKind === "cooling" ? `≈ ${fmt1(d.pth)} kW frigoriferi${d.cop != null ? `; EER ${fmt1(d.cop)}` : ""}.`
      : `≈ ${fmt1(d.pth)} kW${d.cop != null && !d.copPostBuh ? `; COP ${fmt1(d.cop)}` : ""}.`], // pth
    [(d) => d && d.efficiencyKind === "eer" ? "EER stimato della pompa di calore" : d && d.copScope === "plant" ? "COP stimato dopo BUH" : "COP stimato della pompa di calore", "Efficienza stimata", (d) => d && d.efficiencyKind === "eer"
      ? "Potenza frigorifera stimata divisa per assorbimento elettrico stimato. Eredita le incertezze di fluido, sensori, tensione e fattore di potenza. È un EER istantaneo, non stagionale; l’energia misurata su una stagione è più significativa."
      : "Potenza termica stimata divisa per assorbimento elettrico stimato con confini compatibili: dopo BUH con CT e R2T, oppure sola pompa di calore con corrente inverter. Il cablaggio CT decide i carichi inclusi. Indicazione istantanea, non contatore certificato.", (d) => d.copBlock === "tank_heater" ? "Nessun COP: la resistenza del serbatoio può essere inclusa nell’elettricità, ma il calore va direttamente al serbatoio senza attraversare i sensori di mandata; i confini non coincidono."
      : d.copBlock === "buh_no_r2t" ? "Nessun COP: BUH attivo senza sensore successivo. L’elettricità può includere il riscaldatore mentre il calore viene stimato prima di esso."
      : d.copBlock === "mb_scope" ? "COP non disponibile. La guida HomeHub non specifica quali carichi elettrici comprende il registro. Il calore stimato riguarda lo scambiatore a piastre. Per calcolare il COP occorre verificare che entrambi i valori riguardino gli stessi componenti."
      : d.copBlock === "no_pel" ? d.pelHeld ? "Nessun COP: compressore fermo, la corrente inverter è dell’ultimo ciclo e non è attuale." : "Nessun COP: il profilo non fornisce né correnti CT né corrente inverter."
      : d.cop == null ? null
      : d.efficiencyKind === "eer" ? `${fmt1(d.cop)} kW frigoriferi per kW elettrico: ≈ ${fmt1(d.copPth)} kW sottratti con ≈ ${fmt1(d.pel)} kW assorbiti.`
      : d.copScope === "plant" ? `${fmt1(d.cop)} kW termici dopo BUH per kW elettrico stimato da CT: ≈ ${fmt1(d.copPth)} / ≈ ${fmt1(d.pel)} kW. Il cablaggio CT determina i carichi inclusi.`
      : `${fmt1(d.cop)} kW termici per kW elettrico nel confine pompa di calore: ≈ ${fmt1(d.copPth)} / ≈ ${fmt1(d.pel)} kW. BUH è fuori da entrambi i valori.`], // cop
    ["Riscaldatore ausiliario · BUH", "Riscaldatore ausiliario BUH", "Riscaldatore elettrico del circuito acqua posto dopo R1T. Gli stadi possono aumentare mandata e consumo; non è la resistenza interna BSH del serbatoio.", (d) => d.buh1 == null && d.buh2 == null ? null : d.buh2 ? "Stadio 2: entrambi gli stadi scaldano." : d.buh1 ? "Stadio 1: uno stadio scalda." : "Inattivo: nessuno stadio BUH riscalda."], // buh
    ["Resistenza serbatoio", "Resistenza elettrica del serbatoio", "Resistenza a immersione BSH nel serbatoio. Può scaldare con compressore, pompa e portata a zero; il contatto X10A non misura la potenza.", () => { const on = x10aDown() ? null : vOn(/^bsh$/i); return on == null ? null : on ? "Resistenza del serbatoio attiva." : "Inattiva: resistenza del serbatoio spenta."; }], // bsh
    ["Valvola a 3 vie", 0, "L’uscita logica seleziona il serbatoio o gli ambienti. Non è un ritorno meccanico di posizione né una prova di portata.", (d) => d.valveDhw == null ? null : d.valveDhw ? "Il controllo indica il percorso serbatoio. Non dimostra posizione meccanica, portata o carica attiva." : "Il controllo indica il percorso ambienti. Non dimostra posizione meccanica o circolazione."], // valve
    ["Uscita valvola a 2 vie", 0, "Uscita binaria X10A per una 2WV del circuito ambienti. Non indica la posizione meccanica e non equivale alla modalità caldo/freddo.", (d) => d.valve2On == null ? null : d.valve2On ? "X10A indica l’uscita 2WV attiva. Non dimostra riscaldamento attivo o posizione meccanica; verificare modalità e funzionamento ambienti." : "X10A indica l’uscita 2WV inattiva. Da sola non significa raffrescamento e non contraddice una modalità riscaldamento configurata, soprattutto a riposo."], // valve2
    ["Serbatoio ACS", "Serbatoio ACS o accumulo termico", "Serbatoio misurato da R5T. Carica, obiettivo e resistenza BSH sono mostrati separatamente."], // tank
    [(d) => activeSpaceKind(d) === "cool" ? "Circuito raffrescamento" : activeSpaceKind(d) === "heat" ? "Circuito riscaldamento" : "Circuito ambienti", "Circuito ambienti", "Emettitori dell’edificio: radiatori, pavimento o ventilconvettori. L’impianto decide se riscaldano, raffrescano o entrambi; R1T/R4T sono misurati nella pompa e non confermano la loro temperatura.", (d) => d.valveDhw === true ? "Il percorso ambienti non è selezionato; pompa e portata mostrano separatamente un’eventuale circolazione nel serbatoio."
      : waterMoving(d) ? d.thermalMode === "cool" && !compressorRunning(d, 5) && d.pthRaw != null && d.pthRaw > 0
        ? `Acqua residua calda circola verso gli ambienti. R1T interno: ${degC(d.lwt)}; nessun sensore a valle conferma la temperatura degli emettitori. Non è raffrescamento attivo.`
        : `L’acqua va al circuito ${activeSpaceKind(d) === "cool" ? "raffrescamento" : activeSpaceKind(d) === "heat" ? "riscaldamento" : "ambienti"}. R1T interno: ${degC(d.lwt)}; nessun sensore sugli emettitori.`
      : "Pompa e portata attuali non dimostrano circolazione nel ramo ambienti."], // heat
    ["Funzionamento ambienti", "Funzionamento caldo o freddo degli ambienti", "Segnale di normale funzionamento caldo/freddo degli ambienti. Non è la richiesta del termostato e non dimostra da solo che il compressore sia attivo."], // spaceh
    ["Temperatura ambiente", 0, "Temperatura e obiettivo della zona di riferimento; dipendono dalla posizione del sensore."], // room
    ["Pompa di circolazione", "Pompa di circolazione", "Segnale X10A invertito (0 = max, 100 = stop, [0, 100] → 100–0 %); non misura RPM né prova rotazione, prevalenza o portata. Leggere ON/OFF e portata a parte.", (d) => pumpNowText(d, [(n) => `Comando pompa ${n} %.`, "Stato pompa ON.", "La pompa segnala arresto (OFF).", "Stato ON/OFF della pompa sconosciuto.", (n) => `Portata misurata ${n} l/min.`, "Nessuna misura di portata.", "Lo stato OFF segnalato contrasta con la portata; possibili circolazione esterna, post-circolazione o segnali obsoleti.", "Circolazione non confermata."])], // pump
    [(d) => pelMeasured(d) ? "Assorbimento elettrico · HomeHub" : "Assorbimento elettrico stimato", "Assorbimento elettrico", (d) => pelMeasured(d)
      ? "Consumo comunicato dall’ingresso HomeHub 51. La UI non lo calcola, ma la guida pubblica non prova calibrazione, punto di misura o riscaldatori inclusi; non è un contatore certificato dell’impianto."
      : "Stima per COP/EER. Con CT somma tutte le fasi dichiarate e usa corrente × 230 V presunti; tensione e fattore di potenza reali sono ignoti. La corrente inverter copre solo il compressore.", (d) => d.pelHeld ? "Compressore fermo: la corrente inverter è dell’ultimo ciclo e non è attuale; assorbimento ed efficienza non possono essere indicati."
      : d.pel == null ? "Questo profilo non offre una lettura elettrica attuale; COP/EER non può essere calcolato."
      : d.pelSrc === "MB" ? "Comunicato dall’ingresso HomeHub 51; il confine esatto di misura non è documentato."
      : d.pelSrc === "CT" ? "Stimato con pinze CT; i carichi inclusi dipendono dal cablaggio."
      : "Calcolato dalla corrente inverter, solo compressore."], // pel
    ["Sbrinamento", 0, "Inverte temporaneamente il circuito per rimuovere ghiaccio dallo scambiatore esterno. Normale con freddo umido, preleva brevemente calore dall’acqua.", (d) => d.defrost == null ? null : d.defrost ? "Sbrinamento attivo." : "Inattivo: nessuno sbrinamento in corso."], // defrost
    ["Modalità silenziosa", 0, "Modalità che limita rumore e di solito velocità o potenza dell’unità esterna. Il segnale mostra lo stato, non il livello esatto né l’effetto termico.", (d) => d.quiet == null ? null : d.quiet ? "Modalità silenziosa attiva." : "Inattiva: modalità silenziosa spenta."], // quiet
    ["Linea gas", "Linea gas refrigerante", "Linea frigorifera tra unità nello schema split. In riscaldamento porta gas caldo ad alta pressione al PHE; in raffrescamento il flusso si inverte. Un monoblocco non ha questa linea in campo.", (d) => compressorRunning(d) ? d.rps != null ? `In circolazione: ${fmt1(d.circP)} bar a ${fmt0(d.disch)} °C.` : "In circolazione: HomeHub conferma il compressore; pressione e scarico richiedono X10A." : "Nessuna circolazione frigorifera attiva: compressore fermo. L’equalizzazione dipende dal circuito e dal tempo di arresto."], // rhot
    ["Linea liquido", "Linea liquido refrigerante", "Linea frigorifera tra unità nello schema split. In riscaldamento riporta refrigerante condensato ad alta pressione alla valvola esterna; in raffrescamento il flusso si inverte. Un monoblocco non ha questa linea.", (d) => compressorRunning(d) ? d.rps != null ? `In circolazione: valvola di espansione a ${fmt0(d.eev)} impulsi.` : "In circolazione: HomeHub conferma il compressore; la posizione della valvola richiede X10A." : "Ferma: compressore arrestato."], // rcold
    ["Tubo uscita PHE", "Tubo di uscita PHE", "Acqua che esce dal PHE a R1T e passa per BUH, pompa e 3WV. In riscaldamento/ACS è il lato caldo, in raffrescamento attivo il lato freddo; R1T è prima di BUH e dei rami.", (d) => waterMoving(d) ? `R1T prima di BUH: ${degC(d.lwt)} a ${fmt1(d.flow)} l/min${d.buh1 || d.buh2 ? "; uno stadio BUH è attivo dopo" : ""}.` : "Pompa e portata non dimostrano circolazione in questo tubo."], // wsup
    ["Circuito serbatoio", "Circuito idraulico serbatoio", "Ramo idraulico che carica il serbatoio ACS o l’accumulo. Lo scambiatore interno dipende dal modello; il disegno mostra la funzione, non la costruzione esatta. In questo schema deviato la carica interrompe il flusso diretto agli ambienti.", (d) => d.valveDhw === true ? waterMoving(d) ? `Percorso serbatoio selezionato: ${fmt1(d.flow)} l/min, uscita PHE ${degC(d.lwt)}, serbatoio ${degC(d.tank)}.` : "Percorso serbatoio selezionato, ma pompa e portata non dimostrano una carica attiva." : "Percorso serbatoio non selezionato; il controllo indica gli ambienti."], // wtank
    [(d) => activeSpaceKind(d) === "cool" ? "Ramo raffrescamento" : activeSpaceKind(d) === "heat" ? "Ramo riscaldamento" : "Ramo ambienti", "Ramo idraulico ambienti", "Ramo verso radiatori, pavimento, ventilconvettori o altri emettitori. R1T/R4T sono misurati nell’unità idronica e non provano la temperatura del ramo o il carico dell’edificio.", (d) => d.valveDhw === true ? "Ramo ambienti non selezionato; il controllo indica il serbatoio."
      : waterMoving(d) ? d.thermalMode === "cool" && !compressorRunning(d, 5) && d.pthRaw != null && d.pthRaw > 0
        ? `Circolazione di calore residuo verso gli ambienti a ${fmt1(d.flow)} l/min; nessun raffrescamento attivo. R1T ${degC(d.lwt)}, R4T ${degC(d.ret)}; lato campo non misurato.`
        : `Circolazione verso gli ambienti a ${fmt1(d.flow)} l/min. Sensori interni: R1T ${degC(d.lwt)}, R4T ${degC(d.ret)}.`
      : "Pompa e portata non dimostrano circolazione nel ramo ambienti."], // wheat
    ["Tubo ingresso PHE", "Tubo di ingresso PHE", "Ritorno comune al PHE tramite R4T dopo l’unione dei rami. In riscaldamento è normalmente più freddo di R1T, in raffrescamento attivo più caldo; R4T non è un sensore dedicato sugli emettitori.", (d) => waterMoving(d) ? `Ritorno a ${degC(d.ret)}, ${fmt1(d.flow)} l/min e ${fmt1(d.wp)} bar.` : "Pompa e portata non dimostrano circolazione nel ritorno."], // wret
    ["Portata", "Portata acqua", "Portata del circuito comune. Il minimo dipende dal modello; leggerla con pompa e pressione."], // flow
    ["Stato flussostato", 0, "Ingresso binario X10A; non misura l/min né conferma la portata minima.", (d) => d.flowSwitch == null ? null : d.flowSwitch ? `X10A attivo; confrontare con pompa e ${fmt1(d.flow)} l/min.` : `X10A inattivo; con pompa attiva confrontare ${fmt1(d.flow)} l/min e guasti 7H/C0.`], // flow_switch
    ["Pressione acqua", 0], // wp
  ],
);

HOMEHUB_LABEL_I18N.it = homeHubValues([
"Obiettivo mandata riscaldamento · zona principale", // h1
  "Obiettivo mandata raffrescamento · zona principale", // h2
  "Modalità caldo o freddo", // h3
  "Climatizzazione abilitata", // h4
  "Obiettivo riscaldamento · zona principale", // h6
  "Obiettivo raffrescamento · zona principale", // h7
  "Modalità silenziosa", // h9
  "Obiettivo riscaldamento ACS", // h10
  "Riscaldamento ACS abilitato", // h12
  "Modalità booster ACS attiva", // h13
  "Stato diagnostico dell’unità", // i21
  "Codice guasto dell’unità", // i22
  "Sottocodice guasto dell’unità", // i23
  "Pompa di circolazione attiva", // i30
  "Compressore attivo", // i31
  "Resistenza serbatoio attiva", // i32
  "Disinfezione serbatoio attiva", // i33
  "Sbrinamento o riavvio", // i35
  "Avvio a caldo", // i36
  "Posizione valvola a 3 vie", // i37
  "Modalità attuale caldo o freddo", // i38
  "Mandata all’uscita PHE", // i40
  "Mandata dopo BUH", // i41
  "Temperatura di ritorno", // i42
  "Temperatura serbatoio ACS", // i43
  "Temperatura esterna", // i44
  "Temperatura refrigerante lato liquido", // i45
  "Portata", // i49
  "Temperatura ambiente zona principale", // i50
  "Assorbimento elettrico", // i51
  "Funzionamento ACS", // i52
  "Funzionamento ambienti", // i53
  "Modo climatico zona principale", // h53
  "Correzione mandata · zona principale", // h54
  "Correzione raffrescamento · zona principale", // h55
  "Modalità Smart Grid", // h56
  "Limite potenza per accumulo", // h57
  "Limite generale di potenza", // h58
]);

DESCRIPTION_I18N.it = descriptionValues([
  ["Temperatura obiettivo del serbatoio ACS o dell’accumulo termico."], // 0
  ["Lettura di un secondo sensore del serbatoio, per esempio quello inferiore in un accumulo con due sensori."], // 1
  ["Temperatura indicata dal sensore del serbatoio R5T."], // 2
  ["La modalità potente avvia subito la carica del serbatoio fino all’obiettivo comfort o accumulo."], // 3
  ["Preriscaldamento X10A prima di richiesta/programma; non è la disinfezione HomeHub e non la prova."], // 4
  ["L’ingresso HomeHub 33 indica la disinfezione attiva; un impulso fra due letture Modbus può non essere registrato."], // 5
  ["Stato termostato proprio del controllo esterno, distinto dalla richiesta dell’unità interna e non prova del compressore."], // 6
  ["Bit esterno a bassa rumorosità; livello e causa del comando non sono dimostrati."], // 7
  ["Bit dell’ingresso solare idronico; funzione e polarità non sono dimostrate."], // 8
  ["Bit di fase del controllo per attesa riavvio o sequenza di avvio, non per calore utile."], // 9
  ["Operazione interna che riporta l’olio refrigerante al compressore."], // 10
  ["Fase di equalizzazione della pressione frigorifera, non misura di pressione o posizione valvola."], // 11
  ["Bit proprietario di richiesta del controllo esterno, senza livello di comando documentato."], // 12
  ["Bit di comando/stato della valvola a 4 vie; non conferma la posizione meccanica."], // 13
  ["Bit di comando/stato del riscaldatore carter; non misura corrente o temperatura del compressore."], // 14
  ["Uno di tre bit proprietari di elettrovalvola/uscita; nome, movimento e polarità non sono confermati."], // 15
  ["Sottocodice numerico del controllo interno; integra il guasto principale senza una tabella validata per modello."], // 16
  ["Comando/stato logico di una valvola opzionale del circuito a pavimento, non posizione o portata."], // 17
  ["Bit unità interna «sistema spento»; non prova che pompe, riscaldatori e protezioni siano disalimentati."], // 18
  ["Ingresso termostato esterno della zona aggiuntiva per caldo o freddo, non temperatura o stato compressore."], // 19
  ["Bit di richiesta del termostato ambiente principale per caldo o freddo, non conferma di erogazione."], // 20
  ["Uno di quattro bit grezzi del limite di potenza; non ricavare uno stadio finché la codifica non è dimostrata."], // 21
  ["Bit di comando/stato del riscaldatore PHE; non è noto se sia comando o feedback e non prova corrente."], // 22
  ["Abilitazione del riscaldamento ACS dal registro 12; ON = abilitato, OFF = disabilitato, senza provare carica attiva."], // 23
  ["Richiesta modalità booster/rapida ACS dal registro 13; ON = richiesta o attiva, OFF = funzionamento normale."], // 24
  ["Il riscaldamento ripristina il serbatoio al proprio obiettivo dopo la discesa sotto la soglia di avvio."], // 25
  ["Profilo programmato: Comfort usa l’obiettivo alto ed Eco quello basso."], // 26
  ["In un sistema ibrido, richiesta ACS del controllo alla caldaia."], // 27
  ["La valvola deviatrice invia acqua al serbatoio ACS o al circuito ambienti; la posizione non prova attività."], // 28
  ["Stato X10A ON/OFF dell’uscita per una 2WV opzionale; non prova modalità, tensione o posizione meccanica."], // 29
  ["Apertura della valvola miscelatrice di una seconda zona."], // 30
  ["Obiettivo di mandata della modalità riscaldamento o raffrescamento selezionata."], // 31
  ["Temperatura di mandata miscelata di una zona secondaria, dopo la valvola miscelatrice."], // 32
  ["Temperatura dopo BUH, di solito R2T; include il suo apporto ma non prova la temperatura agli emettitori."], // 33
  ["R1T esce dal PHE prima di BUH; con R4T e portata stima la potenza per modo, ma la posizione dipende dall’unità."], // 34
  ["Temperatura R4T in ingresso PHE sul ritorno comune; il ΔT va valutato col modo, non con 5 K universali."], // 35
  ["Portata nel circuito idronico comune; il minimo dipende da modello e modo e una portata bassa può causare 7H."], // 36
  ["Pressione dell’acqua nel circuito idraulico chiuso.","Molti manuali Altherma richiedono più di 1 bar all’ingresso della pompa. L’intervallo ammesso dipende dal modello, dall’altezza dell’impianto e dal vaso di espansione. A 1,0 bar o meno, consultare il manuale dell’unità esatta."], // 37
  ["Comando X10A invertito: 0 = max, 100 = stop ([0, 100] → 100–0 %). Non misura RPM né prova rotazione, prevalenza o portata; leggere ON/OFF e portata a parte."], // 38
  ["Stato della pompa idronica; il funzionamento non prova da solo uno scambio termico utile."], // 39
  ["Stato della pompa di un circuito solare termico, distinta dalla pompa idronica della pompa di calore."], // 40
  ["Velocità indicata della pompa nominata dal profilo; scala e circuito dipendono dal modello."], // 41
  ["Stato X10A del flussostato: ON indica movimento, non l/min o minimo; alcuni modelli non documentano un contatto fisico."], // 42
  ["Modalità attuale del lato idronico: stop, riscaldamento, raffrescamento, ACS o combinazione; non prova attività."], // 43
  ["Comando Smart Grid a quattro stati letto da HomeHub o da due contatti X10A; non è la modalità caldo/freddo."], // 44
  ["Modalità ambienti attuale, riscaldamento o raffrescamento; non prova che il compressore sia attivo."], // 45
  ["Selezione HomeHub configurata: Auto, Riscaldamento o Raffrescamento; non è lo stato esterno attuale."], // 46
  ["Stato comunicato dall’unità esterna, per esempio Stop, Riscaldamento o Raffrescamento; non prova calore utile."], // 47
  ["Il registro 35 di HomeHub indica sia lo sbrinamento sia il riavvio del compressore.", "Il segnale è spento durante il funzionamento stabile. Con il segnale acceso è in corso lo sbrinamento o la preparazione al riavvio."], // 48
  ["Flag avvio a caldo su registro 36; OFF = regime normale, ON = breve preriscaldamento dello scambiatore."], // 49
  ["Lo sbrinamento rimuove la brina dallo scambiatore dell’unità esterna.", "È normale con tempo freddo e umido. Il solo segnale non basta per stabilire se i cicli siano troppo frequenti."], // 50
  ["Classe del guasto attivo: Normale, Errore, Avviso o Attenzione."], // 51
  ["Significato del codice guasto comunicato ora"], // 52
  ["Funzionamento di emergenza dopo un guasto della pompa di calore, con eventuale BUH o caldaia."], // 53
  ["Relè di allarme dell’unità, attivo per segnalare un guasto a un sistema esterno collegato."], // 54
  ["Obiettivo di temperatura ambiente della zona principale in riscaldamento o raffrescamento."], // 55
  ["Richiesta interna «thermo ON»; non identifica il carico né prova il compressore, e «Space heating Operation» non è richiesta."], // 56
  ["Stato del terminale di uscita «Space H Operation», non del normale funzionamento ambienti."], // 57
  ["Indica se il normale funzionamento caldo/freddo degli ambienti è abilitato o attivo, non una richiesta termostato."], // 58
  ["Temperatura ambiente obiettivo della zona controllata dal sensore proprio dell’unità."], // 59
  ["Temperatura ambiente misurata dal sensore integrato o cablato; il suo ruolo dipende dal metodo di controllo."], // 60
  ["Protezione scarico: ON/OFF attuale + contatore 0–7; solo aumento comparabile = attività, non causa; soglia, reset e ritorno 7→0 ignoti."], // 61
  ["Protezione corrente inverter: ON/OFF attuale + contatore 0–7; solo aumento comparabile = attività, non causa; soglia, reset e ritorno 7→0 ignoti."], // 62
  ["Protezione alta pressione: ON/OFF attuale + contatore 0–7; solo aumento comparabile = attività, non causa; soglia, reset e ritorno 7→0 ignoti."], // 63
  ["Protezione bassa pressione: ON/OFF attuale + contatore 0–7; solo aumento comparabile = attività, non causa; soglia, reset e ritorno 7→0 ignoti."], // 64
  ["Protezione termica inverter: ON/OFF attuale + contatore 0–7; solo aumento comparabile = attività, non causa; soglia, reset e ritorno 7→0 ignoti."], // 65
  ["Bit interno generico di limitazione non assegnato alle cinque protezioni; non è una diagnosi della causa."], // 66
  ["Temperatura acqua in ingresso o uscita PHE, che trasferisce calore fra refrigerante e circuito idronico."], // 67
  ["Temperatura di un sensore dello scambiatore esterno; da sola non dimostra ghiaccio sulla batteria."], // 68
  ["Temperatura esterna misurata dall’unità per compensazione climatica e controllo."], // 69
  ["Gas caldo in uscita dal compressore; dipende da pressione, velocità, modo e carico. Un valore o intervallo di altra famiglia non prova guasto né carenza di refrigerante."], // 70
  ["Temperatura del gas refrigerante freddo a bassa pressione che ritorna al compressore."], // 71
  ["Temperatura del refrigerante nella linea liquido tra gli scambiatori."], // 72
  ["Temperatura del refrigerante all’ingresso/uscita dell’evaporatore."], // 73
  ["Temperatura della linea di iniezione refrigerante usata per controllo e protezione del ciclo."], // 74
  ["Temperatura in una zona bifase, liquido e vapore, del circuito frigorifero; non è un setpoint."], // 75
  ["Sensore di sbrinamento esterno; posizione e controllo dipendono dal modello. Un punto non prova ghiaccio su tutta la batteria né la fine dello sbrinamento."], // 76
  ["Temperatura di saturazione calcolata dalla pressione; non è un sensore separato né una pressione in bar."], // 77
  ["Pressione alta/bassa: valutare un andamento stabile con stesso modo/modello; avvio, ritorno olio e sbrinamento la cambiano. Nessun intervallo universale."], // 78
  ["Velocità del compressore inverter in rps; dipende dal modello e non misura direttamente la potenza termica."], // 79
  ["Comando EEV in passi, senza riscontro meccanico, non % o portata. Da solo non prova movimento, blocco o carenza di refrigerante."], // 80
  ["Temperatura dell’elettronica di comando del motore ventilatore esterno."], // 81
  ["Velocità del ventilatore esterno in stadio o rpm."], // 82
  ["Obiettivo interno per modello/modo; confrontare con la saturazione dalla pressione corrispondente. Lo scarto non diagnostica causa o carica."], // 83
  ["Obiettivo interno di temperatura scarico/porta compressore usato dalle protezioni."], // 84
  ["ΔT obiettivo fra mandata e ritorno; dipende da modello e modo e non segue una regola universale di 5 K."], // 85
  ["Refrigerante caricato nell’unità, per esempio R32 o R410A, base della curva pressione-temperatura."], // 86
  ["Temperatura misurata su una porta del compressore per controllo e protezione interni."], // 87
  ["Lettura di pressione del circuito frigorifero dell’unità esterna."], // 88
  ["Corrente di fase L1/L2/L3 da CT; la stima a 230 V non è calibrata e ignora tensione reale e fattore di potenza."], // 89
  ["Corrente assorbita dall’inverter del compressore, indicatore approssimativo del suo carico."], // 90
  ["Temperatura del dissipatore inverter/elettronica di potenza esterna."], // 91
  ["Stadio attivo del riscaldatore ausiliario BUH; 0 significa nessuno e i motivi dipendono dal controllo."], // 92
  ["Stadio della resistenza elettrica dell’unità idronica che aggiunge calore all’acqua."], // 93
  ["Ingresso HomeHub 32: stato ON/OFF BSH, non potenza; l’ingresso 51 è consumo della pompa di calore, non di BSH."], // 94
  ["Resistenza elettrica immersa BSH del serbatoio ACS; X10A indica solo ON/OFF, non la potenza."], // 95
  ["Catena di protezione termica di un riscaldatore; uno stato aperto richiede codice guasto e controllo elettrico."], // 96
  ["Protezione antigelo delle tubazioni; dipende dal modello, richiede alimentazione e non copre un blackout."], // 97
  ["Stato antigelo X10A; senza dati del modello non identifica pompa, riscaldatore o area protetta."], // 98
  ["Lettura del circuito geotermico a salamoia e della sua pompa; limiti e fluido dipendono dall’impianto."], // 99
  ["Modalità sorgente di un sistema ibrido: sola pompa di calore, combinata o sola caldaia; non è calore misurato."], // 100
  ["Obiettivo di mandata durante il riscaldamento ibrido, non temperatura misurata."], // 101
  ["Permesso/stato di funzionamento bivalente con seconda sorgente; ON non prova caldaia accesa."], // 102
  ["Richiesta attuale alla caldaia in un sistema bivalente/ibrido; non prova bruciatore o calore erogato."], // 103
  ["Obiettivo temperatura acqua richiesto per riscaldamento a caldaia, non temperatura misurata."], // 104
  ["Valore bivalente interno BE_COP; significato e scala X10A non documentati, non è il COP attuale."], // 105
  ["Ingresso esterno rete elettrica, Smart Grid o solare; l’azione dipende dalla configurazione del contatto."], // 106
  ["Capacità nominale/classe dell’unità interna o esterna, in kW o codice; non è una misura attuale."], // 107
  ["La modalità silenziosa riduce il rumore esterno e può limitare la capacità disponibile."], // 108
  ["Stato diagnostico HomeHub: Nessun errore, Guasto o Avviso; lo stato solo non identifica la causa."], // 109
  ["Significato del codice guasto comunicato ora"], // 110
  ["Sottocodice numerico del codice Daikin vicino; va letto solo insieme allo stato e al codice principale."], // 111
  ["Indica se HomeHub comunica il compressore attivo; non fornisce velocità o capacità."], // 112
  ["Indica se il normale funzionamento ACS è attivo, non il motivo dell’avvio."], // 113
  ["Indica se il normale funzionamento caldo/freddo degli ambienti è attivo."], // 114
  ["Uscita PHE prima di BUH; confrontarla col ritorno solo con circolazione per ottenere il ΔT."], // 115
  ["Temperatura di mandata dopo BUH; un aumento va confermato dallo stato BUH."], // 116
  ["Temperatura acqua nel serbatoio ACS."], // 117
  ["Temperatura linea liquido; il rapporto dipende dal modo e un valore isolato non diagnostica."], // 118
  ["Temperatura ambiente della zona principale comunicata dal comando remoto."], // 119
  ["Consumo elettrico comunicato via HomeHub; dipende da modo e carichi e non va attribuito tutto al compressore."], // 120
  ["Obiettivo mandata riscaldamento principale letto da HomeHub; il firmware è solo lettura."], // 121
  ["Obiettivo mandata raffrescamento principale letto da HomeHub; può restare visibile senza raffrescamento attivo."], // 122
  ["Abilitazione del circuito ambienti: è l’interruttore, non l’attività attuale."], // 123
  ["Il funzionamento silenzioso riduce il rumore e può limitare la capacità disponibile."], // 124
  ["Obiettivo del serbatoio per riscaldamento ACS; la soglia di avvio dipende anche da isteresi e programma."], // 125
  ["Correzione −10…+10 K dell’obiettivo mandata riscaldamento; non prova calore senza funzionamento ambienti."], // 126
  ["Correzione −10…+10 K dell’obiettivo mandata raffrescamento; non prova freddo senza funzionamento ambienti e modalità freddo attivi."], // 127
  ["Limite accumulo in Avvio consigliato; prevale il minore col limite generale e non è consumo."], // 128
  ["Limite elettrico generale HomeHub, anche in funzionamento libero; è un tetto, non consumo misurato."], // 129
  ["Sceglie per la zona principale tra setpoint fisso o climatico, anche con programmazione."], // 130
]);

MODEL_DESCRIPTION_I18N.it = modelDescriptionValues([
  ["Mostra i codici di errore e avviso segnalati dalla pompa di calore; le brevi descrizioni sono indicazioni generali Daikin e la scomparsa di un codice non dimostra la risoluzione della causa."], // health_fault
  ["Massimo calo orario accettato al sensore del serbatoio R5T.", "Le finestre ≥0,8 K/h sono evidenziate nel grafico del serbatoio. R5T è un punto in un serbatoio stratificato, non l’energia misurata del serbatoio. I segnali di pompa interna e calo da prelievo suggeriscono cause possibili senza provarne una né escludere altre perdite."], // health_dhw_loss
  ["Conta gli avvii del compressore e la durata dei cicli conclusi, traccia gli avvii cumulativi a gradini sopra l’attività del compressore ed evidenzia le raffiche di brevi cicli di riscaldamento. Se mancano misurazioni, alcuni avvii possono sfuggire al conteggio.", "Non esiste un numero fisso di avvii considerato normale. Con dati sufficienti, questo controllo considera adeguata una durata media di almeno 10 minuti per i cicli di riscaldamento conclusi."], // health_cycling
  ["Sbrinamento", "≥3 associati, >15% del tempo di marcia del compressore con stati compressore e sbrinamento leggibili. Regola interna, non Daikin; mancano umidità e temperatura dell’intera batteria."], // health_defrost
  ["Andamento 24 h della pressione dell’acqua nel circuito idraulico chiuso (X10A, minimi su 5 min).", "Guida al grafico: >1,0 bar normale, ≤1,0 bar bassa, ≤0,5 bar critica (diagnosi da 60 s continui). La pressione di riempimento ed esercizio ammessa dipende dal manuale esatto del modello e dall’altezza dell’impianto; il valore da solo non prova perdite o guasti."], // health_pressure
  ["Portata minima dopo 60 s di marcia continua della pompa interna; a parte: statistiche ponderate per campione di salto termico acqua, portata e comando pompa dopo 600 s di avviamento in riscaldamento.", "Non è portata nominale né prova di carico parziale. Riguarda lo scambiatore lato acqua comune. Il comando pompa non misura giri o prevalenza. Filtro di progetto 600 s (lacune ≤15 s): non prova regime stazionario, confronto con obiettivo o causa idraulica."], // health_flow
  ["Tempo ON BUH/BSH", "non energia né prova di calore inutile."], // health_heater
  ["Contatori interni sperimentali Daikin (0–7) confrontati tra letture consecutive, anche a compressore fermo o nei passaggi di stato. Daikin non documenta soglie né azzeramenti; lacune e reset vengono esclusi. Contatori stabili non escludono limitazioni e un aumento non prova guasti né cause."], // health_retries
  ["RAM 24 h: stabile o cali recuperati; calo continuo, possibile perdita; riavvio compatibile alimentato: curva RAM possibile; altrimenti solo 5 min datati compatibili del registro flash a ora sincronizzata. Passi di 5 min possono celare pause brevi; aperto/recenti non salvati possono mancare."], // free_heap
  ["Massimo blocco contiguo richiesto da TLS/OTA; se cala con RAM totale stabile indica frammentazione."], // max_alloc
  ["Capacità nominale dell’unità esterna dalla pagina identificativa, non potenza prodotta ora."], // capacity
  ["Capacità nominale dell’UNITÀ INTERNA; non va attribuita all’esterna o all’intero sistema."], // capacity_iu
  ["Anche con la capacità nominale dichiarata, i candidati rimasti possono decodificare alcuni valori in modo diverso; confronta l’ID esterna con la targa per il modello esatto."], // candidates
  ["Senza capacità esterna i candidati possono differire; il firmware usa la miglior corrispondenza interna senza certezza, da verificare sulla targa."], // candidates_nocap
  ["Byte identificativi dell’unità esterna senza mappa pubblica dei nomi; in caso ambiguo confrontarli con la targa."], // oueeprom
]);

FAULT_CODE_I18N.it = faultCodeValues([
  "Problema di portata dell’acqua", // 7H
  "Guasto del sensore temperatura di ritorno", // 80
  "Guasto del sensore temperatura di mandata", // 81
  "Protezione antigelo dello scambiatore attivata", // 89
  "Aumento anomalo della temperatura in uscita ACS", // 8F
  "Aumento anomalo della temperatura di mandata", // 8H
  "Guasto del rilevamento del passaggio per lo zero", // A1
  "Problema di limitazione alta pressione o protezione antigelo", // A5
  "Riscaldatore ausiliario surriscaldato o non collegato", // AA
  "Resistenza del bollitore surriscaldata", // AC
  "Disinfezione antilegionella del bollitore non completata", // AH
  "Tempo di riscaldamento ACS superato", // AJ
  "Guasto del sensore di portata", // C0
  "Guasto del sensore temperatura dello scambiatore", // C4
  "Guasto di un sensore dello scambiatore", // C5
  "Guasto del sensore temperatura ambiente", // CJ
  "Scheda elettronica dell’unità esterna guasta", // E1
  "Guasto del rilevamento corrente di dispersione", // E2
  "Pressostato di alta dell’unità esterna intervenuto", // E3
  "Guasto della pressione di aspirazione", // E4
  "Motore del compressore inverter esterno surriscaldato", // E5
  "Mancato avvio del compressore esterno", // E6
  "Guasto del motore ventilatore esterno", // E7
  "Sovratensione all’ingresso dell’unità esterna", // E8
  "Guasto della valvola di espansione elettronica", // E9
  "Problema di commutazione raffrescamento/riscaldamento dell’unità esterna", // EA
  "Aumento anomalo della temperatura del bollitore", // EC
  "Guasto temperatura del tubo di mandata dell’unità esterna", // F3
  "Pressione anormalmente alta dell’unità esterna in raffrescamento", // F6
  "Pressione esterna anormalmente alta; pressostato di alta intervenuto", // FA
  "Guasto del sensore di tensione o corrente esterno", // H0
  "Guasto di un sensore temperatura esterno", // H1
  "Guasto del pressostato di alta esterno", // H3
  "Guasto della protezione da sovraccarico del compressore", // H5
  "Guasto del sensore di rilevamento posizione esterno", // H6
  "Guasto del sistema CT d’ingresso del compressore esterno", // H8
  "Guasto del sensore aria esterna dell’unità esterna", // H9
  "Guasto del sensore temperatura del bollitore", // HC
  "Guasto del sensore pressione acqua", // HJ
  "Guasto del sensore del tubo di mandata esterno", // J3
  "Guasto del sensore dello scambiatore esterno", // J6
  "Guasto del sensore di alta pressione esterno", // JA
  "Guasto della scheda inverter", // L1
  "Aumento anomalo della temperatura nel quadro di controllo esterno", // L3
  "Aumento anomalo della temperatura del dissipatore inverter esterno", // L4
  "Sovracorrente DC rilevata nell’inverter esterno", // L5
  "Protezione termica della scheda inverter intervenuta", // L8
  "Protezione dal blocco del compressore intervenuta", // L9
  "Guasto del sistema di comunicazione esterno", // LC
  "Squilibrio o perdita di fase dell’alimentazione", // P1
  "Tensione DC anomala rilevata", // P3
  "Guasto del sensore temperatura del dissipatore esterno", // P4
  "Impostazione della capacità non compatibile", // PJ
  "Refrigerante insufficiente nell’unità esterna", // U0
  "Sequenza fasi invertita o perdita di fase", // U1
  "Guasto della tensione di rete dell’unità esterna", // U2
  "Asciugatura del massetto radiante non completata correttamente", // U3
  "Problema di comunicazione tra unità interna ed esterna", // U4
  "Problema di comunicazione con l’interfaccia utente", // U5
  "Guasto di trasmissione tra CPU principale e CPU inverter esterna", // U7
  "Problema di comunicazione con adattatore LAN, termostato ambiente o USB", // U8
  "Combinazione o compatibilità errata tra unità", // UA
  "Tubazioni invertite o cablaggio di comunicazione difettoso", // UF
], "Non viene trasmesso alcun codice di guasto.", "Non è disponibile una breve descrizione per questo codice.", "La lettura del codice di guasto non è al momento disponibile.");

MB_DELTA_I18N.it = mbDeltaValues([
  "a compressore fermo X10A conserva il valore dell’ultimo ciclo; il registro HomeHub continua a essere letto, ma non ha un orario di misura", // outdoor_air
  "i due valori provengono da regolatori ambiente diversi", // room_temp
]);
