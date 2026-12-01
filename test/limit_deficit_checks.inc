static void test_limit_deficit_core() {
    namespace ld = daik::logic::limit_deficit;
    namespace lh = daik::logic::limit_deficit_hourly;
    using Ch     = ld::LimiterChannel;
    using B      = ld::Bit;

    static_assert(ld::LIMITER_CHANNELS == 9, "9 limiter channels");
    static_assert(ld::CAP_DEFICIT == (1u << 9), "CAP_DEFICIT bit 9");
    static_assert(ld::CAP_RETRIES == (1u << 10), "CAP_RETRIES bit 10");
    static_assert(ld::MAX_GAP_US == 15000000LL, "15 s max gap");
    static_assert(ld::SETTLE_US == 900000000LL, "900 s settling");
    static_assert(ld::DEFICIT_THRESHOLD_TENTHS == -20, "-2.0 K threshold");
    static_assert(ld::NOTICE_US == 1800000000LL, "1800 s notice");
    static_assert(ld::MAX_CONSECUTIVE_DEFICIT_US == 86400000000ULL, "24 h consecutive cap");

    auto run_step = [](ld::State& st, ld::Hour& hour, ld::Totals& totals, int64_t t,
                       const ld::Sample& s, uint16_t caps, uint32_t gen = 1, uint32_t schema = 2) {
        lh::reset_hour(hour);
        const auto adm = ld::step(st, hour, t, gen, schema, caps, s, true);
        ld::merge(totals, hour);
        return adm;
    };

    // 1. Settling boundary split and brief recovery keeping settled state.
    {
        const uint16_t caps =
            ld::CAP_DEFICIT | ld::limiter_mask(Ch::SilentMode) | ld::limiter_mask(Ch::PowerLimit);
        ld::State  st{};
        ld::Hour   hour{};
        ld::Totals totals{};
        totals.min_deviation_tenths = INT16_MAX;

        auto sh = [&](int16_t lwt, int16_t target, B silent, B pl, uint8_t pl_mask = 0) {
            ld::Sample s{};
            s.space_heating_confirmed         = true;
            s.lwt_tenths                      = lwt;
            s.target_tenths                   = target;
            s.power_limit_steps_mask          = pl_mask;
            s.limiter[size_t(Ch::SilentMode)] = silent;
            s.limiter[size_t(Ch::PowerLimit)] = pl;
            return s;
        };

        int64_t t = 1000000;
        CHECK(run_step(st, hour, totals, t, sh(300, 350, B::Off, B::Off), caps) ==
              ld::Admission::Seeded);
        CHECK(totals.samples == 1 && totals.settled_samples == 0 && totals.deficit_samples == 0);
        // Walk 890 s in 10 s steps -> still settling (total 890 s).
        for (int i = 0; i < 89; ++i) {
            t += 10000000LL;
            run_step(st, hour, totals, t, sh(300, 350, B::Off, B::Off), caps);
        }
        CHECK(!st.settled && st.settling_us == 890000000ULL);
        CHECK(totals.space_heating_us == 890000000ULL && totals.settled_us == 0);

        // Next 15 s crosses 900 s settling (10 s pre-settle + 5 s settled).
        // Previous endpoint at 890 s was NOT settled -> settled_us += 5 s, deficit_us == 0.
        t += 15000000LL;
        run_step(st, hour, totals, t, sh(300, 350, B::Off, B::Off), caps);
        CHECK(st.settled);
        CHECK(hour.space_heating_us == 15000000U);
        CHECK(hour.settled_us == 5000000U);
        CHECK(hour.deficit_us == 0);
        CHECK(totals.settled_samples == 1 && totals.deficit_samples == 1);

        // Next 10 s: BOTH endpoints settled and deficit <= -2.0 K -> unthrottled_deficit_us += 10
        // s.
        t += 10000000LL;
        run_step(st, hour, totals, t, sh(325, 350, B::Off, B::Off), caps);
        CHECK(hour.settled_us == 10000000U && hour.deficit_us == 10000000U);
        CHECK(hour.unthrottled_deficit_us == 10000000U);
        CHECK(totals.min_deviation_tenths == -50);

        // Brief improvement to -15 tenths (> -20): breaks streak, keeps st.settled == true.
        t += 10000000LL;
        run_step(st, hour, totals, t, sh(335, 350, B::Off, B::Off), caps);
        CHECK(st.settled);
        CHECK(st.current_consecutive_deficit_us == 0);
        CHECK(hour.deficit_us == 0 && totals.max_consecutive_deficit_us == 10000000ULL);

        // Setpoint change resets settling immediately.
        t += 10000000LL;
        run_step(st, hour, totals, t, sh(330, 360, B::Off, B::Off), caps);
        CHECK(!st.settled && st.settling_us == 0);
    }

    // 2. Crucial 1799 s unthrottled + 1 s limited counterexample.
    {
        const uint16_t caps =
            ld::CAP_DEFICIT | ld::limiter_mask(Ch::SilentMode) | ld::limiter_mask(Ch::LowNoise);
        ld::State  st{};
        ld::Hour   hour{};
        ld::Totals totals{};
        totals.min_deviation_tenths = INT16_MAX;

        auto mk = [&](B silent, B ln) {
            ld::Sample s{};
            s.space_heating_confirmed         = true;
            s.lwt_tenths                      = 310;
            s.target_tenths                   = 350;
            s.limiter[size_t(Ch::SilentMode)] = silent;
            s.limiter[size_t(Ch::LowNoise)]   = ln;
            return s;
        };
        int64_t t = 1000000LL;
        run_step(st, hour, totals, t, mk(B::Off, B::Off), caps);
        // Settle 900 s in 10 s steps.
        for (int i = 0; i < 90; ++i) {
            t += 10000000LL;
            run_step(st, hour, totals, t, mk(B::Off, B::Off), caps);
        }
        CHECK(st.settled && totals.deficit_us == 0);
        // Step 90 (t=901000000) already set st.settled = true and st.prev_deficit = true,
        // so the +1s step adds 1s unthrottled; 179 * 10s + 8 * 1s then reaches 1799s total.
        t += 1000000LL;
        run_step(st, hour, totals, t, mk(B::Off, B::Off), caps);
        for (int i = 0; i < 179; ++i) {
            t += 10000000LL;
            run_step(st, hour, totals, t, mk(B::Off, B::Off), caps);
        }
        for (int i = 0; i < 8; ++i) {
            t += 1000000LL;
            run_step(st, hour, totals, t, mk(B::Off, B::Off), caps);
        }
        CHECK(totals.unthrottled_deficit_us == 1799000000ULL);
        // 1 s transition Off->On -> unknown_limiter_deficit_us += 1s, then 1 s On->On ->
        // any_limiter_deficit_us += 1s.
        t += 1000000LL;
        run_step(st, hour, totals, t, mk(B::On, B::Off), caps);
        t += 1000000LL;
        run_step(st, hour, totals, t, mk(B::On, B::Off), caps);
        CHECK(totals.deficit_us == 1801000000ULL);
        CHECK(totals.unthrottled_deficit_us == 1799000000ULL);
        CHECK(totals.unknown_limiter_deficit_us == 1000000ULL);
        CHECK(totals.any_limiter_deficit_us == 1000000ULL);
        CHECK(totals.overlap_deficit_us[size_t(Ch::SilentMode)] == 1000000ULL);
        CHECK(ld::deficit_notice(totals));
        CHECK(!ld::limited_deficit_notice(totals));
        CHECK(!ld::overlap_notice(totals, Ch::SilentMode));
    }

    // 3. Unknown vs Unthrottled when one of two supported limiters is unknown.
    {
        const uint16_t caps =
            ld::CAP_DEFICIT | ld::limiter_mask(Ch::SilentMode) | ld::limiter_mask(Ch::PowerLimit);
        ld::State  st{};
        ld::Hour   hour{};
        ld::Totals totals{};
        totals.min_deviation_tenths = INT16_MAX;

        ld::Sample s{};
        s.space_heating_confirmed         = true;
        s.lwt_tenths                      = 280;
        s.target_tenths                   = 350;
        s.limiter[size_t(Ch::SilentMode)] = B::Off;
        s.limiter[size_t(Ch::PowerLimit)] = B::Unknown;
        int64_t t                         = 1000000LL;
        run_step(st, hour, totals, t, s, caps);
        for (int i = 0; i < 92; ++i) {
            t += 10000000LL;
            run_step(st, hour, totals, t, s, caps);
        }
        CHECK(totals.deficit_us == 20000000ULL);
        CHECK(totals.unthrottled_deficit_us == 0);
        CHECK(totals.any_limiter_deficit_us == 0);
        CHECK(totals.unknown_limiter_deficit_us == 20000000ULL);
        CHECK(totals.evaluable_deficit_us[size_t(Ch::SilentMode)] == 20000000ULL);
        CHECK(totals.evaluable_deficit_us[size_t(Ch::PowerLimit)] == 0);
    }

    // 4. Exact -20 vs -19 tenths boundary and all 9 limiter channels independently.
    {
        uint16_t caps = ld::CAP_DEFICIT;
        for (size_t k = 0; k < ld::LIMITER_CHANNELS; ++k)
            caps = static_cast<uint16_t>(caps | ld::limiter_mask(static_cast<Ch>(k)));
        ld::State  st{};
        ld::Hour   hour{};
        ld::Totals totals{};
        totals.min_deviation_tenths = INT16_MAX;

        auto all_on = [&](int16_t lwt, int16_t target) {
            ld::Sample s{};
            s.space_heating_confirmed = true;
            s.lwt_tenths              = lwt;
            s.target_tenths           = target;
            for (size_t k = 0; k < ld::LIMITER_CHANNELS; ++k) s.limiter[k] = B::On;
            s.power_limit_steps_mask = 0x0Fu;
            return s;
        };
        int64_t t = 1000000LL;
        run_step(st, hour, totals, t, all_on(330, 350), caps); // -20 tenths, seeding
        for (int i = 0; i < 90; ++i) {
            t += 10000000LL;
            run_step(st, hour, totals, t, all_on(330, 350), caps);
        }
        CHECK(st.settled && totals.deficit_us == 0);
        // -20 tenths (exact threshold) counts as deficit.
        t += 10000000LL;
        run_step(st, hour, totals, t, all_on(330, 350), caps);
        CHECK(hour.deficit_us == 10000000U);
        CHECK(st.current_consecutive_deficit_us == 10000000ULL);
        CHECK(totals.min_deviation_tenths == -20);
        // -19 tenths (1 tenth above threshold) is NOT deficit, breaks streak, keeps st.settled.
        t += 10000000LL;
        run_step(st, hour, totals, t, all_on(331, 350), caps);
        CHECK(st.settled);
        CHECK(hour.deficit_us == 0);
        CHECK(st.current_consecutive_deficit_us == 0);
        for (size_t k = 0; k < ld::LIMITER_CHANNELS; ++k) {
            CHECK(totals.evaluable_us[k] == 920000000ULL);
            CHECK(totals.active_us[k] == 920000000ULL);
            CHECK(totals.evaluable_deficit_us[k] == 10000000ULL);
            CHECK(totals.overlap_deficit_us[k] == 10000000ULL);
        }
    }
}

static void test_limit_deficit_inputs() {
    namespace ld = daik::logic::limit_deficit;
    namespace li = daik::logic::limit_deficit_input;
    using Inst   = daik::logic::Instrument;
    using Row    = heater_context_host_tests::Row;

    // 1. Strict R1T / Main Setpoint identity: having R2T and Add must NOT satisfy CAP_DEFICIT.
    std::vector<ValueDef> defs;
    auto                  push_inst = [&](Inst id) {
        for (const auto& loc : daik::logic::INSTRUMENT_LOCATORS) {
            if (loc.id == id) {
                const uint8_t sz = (loc.conv == 105) ? 2 : 1;
                defs.push_back(ValueDef{loc.reg, loc.off, loc.conv, sz, 0,
                                        daik::logic::instrument_slug(id), false});
                return;
            }
        }
        std::abort();
    };
    push_inst(Inst::CompressorRps);
    push_inst(Inst::DhwValve);
    push_inst(Inst::IuOperationMode);
    push_inst(Inst::Defrost);
    push_inst(Inst::LeavingWaterPostBuh); // R2T substitute attempt!
    push_inst(Inst::LwSetpointAdd);       // Add setpoint substitute attempt!
    push_inst(Inst::SilentMode);

    daik::logic::ProfileView view1{defs.data(), defs.size(), nullptr, nullptr, "test-r2t", 0, 0};
    auto                     layout = li::resolve_layout("test-r2t", view1);
    auto                     caps   = li::capabilities(layout);
    CHECK(layout.schema_fp != 0);
    CHECK((caps & ld::CAP_DEFICIT) == 0);
    CHECK((caps & ld::limiter_mask(ld::LimiterChannel::SilentMode)) != 0);
    CHECK((caps & ld::CAP_RETRIES) == 0);

    // 2. Full R1T + LwSetpointMain + PowerLimit1 + PowerLimit2 without retries.
    defs.clear();
    push_inst(Inst::CompressorRps);
    push_inst(Inst::DhwValve);
    push_inst(Inst::IuOperationMode);
    push_inst(Inst::Defrost);
    push_inst(Inst::LeavingWaterPreBuh);
    push_inst(Inst::LwSetpointMain);
    push_inst(Inst::PowerLimit1);
    push_inst(Inst::PowerLimit2);
    push_inst(Inst::DropDischarge);

    daik::logic::ProfileView view2{defs.data(), defs.size(), nullptr, nullptr, "test-r1t", 0, 0};
    layout = li::resolve_layout("test-r1t", view2);
    caps   = li::capabilities(layout);
    CHECK((caps & ld::CAP_DEFICIT) != 0);
    CHECK((caps & ld::limiter_mask(ld::LimiterChannel::PowerLimit)) != 0);
    CHECK((caps & ld::limiter_mask(ld::LimiterChannel::DropDischarge)) != 0);
    CHECK((caps & ld::CAP_RETRIES) == 0); // retries independent!

    // Real catalog view check: erga 04-08kw resolves CAP_DEFICIT + limiters independently.
    const auto cat_view =
        daik::def::lookup_view("altherma_erga_e_ehv_ehb_ehvz_e_ej_series_04_08kw");
    const auto cat_layout =
        li::resolve_layout("altherma_erga_e_ehv_ehb_ehvz_e_ej_series_04_08kw", cat_view);
    CHECK((li::capabilities(cat_layout) & ld::CAP_DEFICIT) != 0);

    const auto plan = li::bind_plan(layout, li::Binding{11, 22, 1, 0, 3});
    CHECK(plan.valid);

    std::vector<Row> vals(defs.size());
    for (size_t i = 0; i < defs.size(); ++i) {
        vals[i].reg          = defs[i].reg;
        vals[i].off          = defs[i].offset;
        vals[i].conv         = static_cast<uint16_t>(defs[i].conv);
        vals[i].held         = false;
        vals[i].held_unknown = false;
    }
    vals[0].value = "35";
    vals[1].value = "0";
    vals[2].value = "Heating";
    vals[3].value = "0";
    vals[4].value = "29.5";
    vals[5].value = "35.0";
    vals[6].value = "0"; // PowerLimit1 OFF
    vals[7].value = "1"; // PowerLimit2 ON
    vals[8].value = "0"; // DropDischarge OFF

    const li::Sweep sw{plan.binding, true, true, true};
    auto            snap = li::collect(plan, vals.data(), vals.size(), sw);
    CHECK(snap.admitted);
    CHECK(snap.sample.space_heating_confirmed);
    CHECK(snap.sample.lwt_tenths == 295);
    CHECK(snap.sample.target_tenths == 350);
    CHECK(snap.sample.limiter[size_t(ld::LimiterChannel::PowerLimit)] == ld::Bit::On);
    CHECK(snap.sample.power_limit_steps_mask == 0x02u); // bit 1 = PowerLimit2

    // If PowerLimit2 is held while PowerLimit1 is OFF -> PowerLimit MUST be Unknown (not Off!).
    vals[7].held = true;
    snap         = li::collect(plan, vals.data(), vals.size(), sw);
    CHECK(snap.admitted);
    CHECK(snap.sample.limiter[size_t(ld::LimiterChannel::PowerLimit)] == ld::Bit::Unknown);
    CHECK(snap.sample.power_limit_steps_mask == 0);

    // If PowerLimit1 and PowerLimit2 are BOTH OFF -> PowerLimit == Off!
    vals[7].held  = false;
    vals[7].value = "0";
    snap          = li::collect(plan, vals.data(), vals.size(), sw);
    CHECK(snap.sample.limiter[size_t(ld::LimiterChannel::PowerLimit)] == ld::Bit::Off);

    // Held LeavingWaterPreBuh voids space_heating_confirmed.
    vals[4].held = true;
    snap         = li::collect(plan, vals.data(), vals.size(), sw);
    CHECK(snap.admitted && !snap.sample.space_heating_confirmed);

    // Held_unknown voids the held input cleanly -> not confirmed space heating; PowerLimit still
    // Off.
    vals[4].held         = false;
    vals[0].held_unknown = true;
    snap                 = li::collect(plan, vals.data(), vals.size(), sw);
    CHECK(snap.admitted && !snap.sample.space_heating_confirmed);

    // 3. All 9 limiter channels + PowerLimit1..4 partial & full step masks (0x05, 0x0F, 0x08,
    // held).
    defs.clear();
    push_inst(Inst::CompressorRps);
    push_inst(Inst::DhwValve);
    push_inst(Inst::IuOperationMode);
    push_inst(Inst::Defrost);
    push_inst(Inst::LeavingWaterPreBuh);
    push_inst(Inst::LwSetpointMain);
    push_inst(Inst::DropDischarge);
    push_inst(Inst::DropInvCurrent);
    push_inst(Inst::DropHp);
    push_inst(Inst::DropLp);
    push_inst(Inst::DropFin);
    push_inst(Inst::DropOther);
    push_inst(Inst::SilentMode);
    push_inst(Inst::LowNoise);
    push_inst(Inst::PowerLimit1);
    push_inst(Inst::PowerLimit2);
    push_inst(Inst::PowerLimit3);
    push_inst(Inst::PowerLimit4);

    daik::logic::ProfileView view3{defs.data(), defs.size(), nullptr, nullptr, "test-all9", 0, 0};
    const auto               layout3 = li::resolve_layout("test-all9", view3);
    const auto               caps3   = li::capabilities(layout3);
    CHECK((caps3 & ld::CAP_DEFICIT) != 0);
    for (size_t k = 0; k < ld::LIMITER_CHANNELS; ++k)
        CHECK((caps3 & ld::limiter_mask(static_cast<ld::LimiterChannel>(k))) != 0);
    const auto plan3 = li::bind_plan(layout3, li::Binding{11, 22, 1, 0, 3});
    CHECK(plan3.valid);
    std::vector<Row> vals3(defs.size());
    for (size_t i = 0; i < defs.size(); ++i) {
        vals3[i].reg          = defs[i].reg;
        vals3[i].off          = defs[i].offset;
        vals3[i].conv         = static_cast<uint16_t>(defs[i].conv);
        vals3[i].held         = false;
        vals3[i].held_unknown = false;
    }
    vals3[0].value = "35";
    vals3[1].value = "0";
    vals3[2].value = "Heating";
    vals3[3].value = "0";
    vals3[4].value = "33.0";
    vals3[5].value = "35.0";
    for (size_t i = 6; i < 14; ++i) vals3[i].value = "1";
    vals3[14].value = "1"; // PowerLimit1
    vals3[15].value = "0"; // PowerLimit2
    vals3[16].value = "1"; // PowerLimit3
    vals3[17].value = "0"; // PowerLimit4
    snap =
        li::collect(plan3, vals3.data(), vals3.size(), li::Sweep{plan3.binding, true, true, true});
    CHECK(snap.admitted);
    for (size_t k = 0; k < ld::LIMITER_CHANNELS; ++k) CHECK(snap.sample.limiter[k] == ld::Bit::On);
    CHECK(snap.sample.power_limit_steps_mask == 0x05u);

    vals3[15].value = "1";
    vals3[17].value = "1";
    snap =
        li::collect(plan3, vals3.data(), vals3.size(), li::Sweep{plan3.binding, true, true, true});
    CHECK(snap.sample.power_limit_steps_mask == 0x0Fu);

    // One held step while another step is ON still yields On; held step while all others OFF yields
    // Unknown.
    vals3[14].value = "0";
    vals3[15].value = "0";
    vals3[16].held  = true;
    vals3[17].value = "1";
    snap =
        li::collect(plan3, vals3.data(), vals3.size(), li::Sweep{plan3.binding, true, true, true});
    CHECK(snap.sample.limiter[size_t(ld::LimiterChannel::PowerLimit)] == ld::Bit::On);
    CHECK(snap.sample.power_limit_steps_mask == 0x08u);

    vals3[17].value = "0";
    snap =
        li::collect(plan3, vals3.data(), vals3.size(), li::Sweep{plan3.binding, true, true, true});
    CHECK(snap.sample.limiter[size_t(ld::LimiterChannel::PowerLimit)] == ld::Bit::Unknown);
    CHECK(snap.sample.power_limit_steps_mask == 0x00u);

    vals3[16].held  = false;
    vals3[16].value = "0";
    snap =
        li::collect(plan3, vals3.data(), vals3.size(), li::Sweep{plan3.binding, true, true, true});
    CHECK(snap.sample.limiter[size_t(ld::LimiterChannel::PowerLimit)] == ld::Bit::Off);
    CHECK(snap.sample.power_limit_steps_mask == 0x00u);

    // Boundary rejections & invalid inputs: mismatched sweep, null rows, negative/out-of-range
    // temperatures, non-heating operation mode, and empty/invalid bit values.
    CHECK(!li::accepts(plan3, li::Sweep{li::Binding{99, 22, 1, 0, 3}, true, true, true}));
    CHECK(!li::accepts(plan3, li::Sweep{plan3.binding, false, true, true}));
    CHECK(
        !li::collect(plan3, vals3.data(), vals3.size(), li::Sweep{plan3.binding, true, true, false})
             .admitted);
    snap = li::collect(plan3, static_cast<const Row*>(nullptr), 0,
                       li::Sweep{plan3.binding, true, true, true});
    CHECK(snap.admitted && !snap.sample.space_heating_confirmed);
    vals3[2].value = "Cooling";
    vals3[4].value = "-5.0";
    vals3[5].value = "250.0"; // > 200.0 C temp limit -> rejected
    vals3[6].value = "0";     // Off bit
    vals3[7].value = "x";     // Invalid bit -> Unknown
    snap =
        li::collect(plan3, vals3.data(), vals3.size(), li::Sweep{plan3.binding, true, true, true});
    CHECK(snap.admitted);
    CHECK(!snap.sample.space_heating_confirmed);
    CHECK(snap.sample.target_tenths == 0);
    CHECK(snap.sample.limiter[0] == ld::Bit::Off);
    CHECK(snap.sample.limiter[1] == ld::Bit::Unknown);
}

static void test_limit_deficit_hourly_and_payload() {
    namespace ld = daik::logic::limit_deficit;
    namespace lh = daik::logic::limit_deficit_hourly;
    using namespace daik::logic;

    static_assert(lh::DATA_BYTES <= HISTORY_JOURNAL_PAYLOAD_BYTES, "fits in 192B journal slot");
    static_assert(lh::DATA_BYTES == 66 + ld::LIMITER_CHANNELS * 12,
                  "wired 12 B per limiter channel");
    static_assert(lh::FENCE_BYTES <= HISTORY_JOURNAL_PAYLOAD_BYTES, "fence fits in 192B");

    // 1. Hour-seam split validation.
    lh::Split     sp;
    const int64_t seam_us = 100LL * lh::HOUR_US;
    CHECK(lh::split(ld::Admission::Continued, seam_us - 4000000LL, seam_us + 6000000LL, sp));
    CHECK(sp.count == 2 && sp.interval_us == 10000000U);
    CHECK(sp.pieces[0].bucket == 99 && sp.pieces[0].duration_us == 4000000U &&
          !sp.pieces[0].samples);
    CHECK(sp.pieces[1].bucket == 100 && sp.pieces[1].duration_us == 6000000U &&
          sp.pieces[1].samples);
    CHECK(lh::valid_split(sp));
    // Boundary split checks: negative clock rejected, exact seam at HOUR_US - 1 -> HOUR_US,
    // zero-gap rejected.
    CHECK(!lh::split(ld::Admission::Seeded, -1, -1, sp));
    CHECK(lh::split(ld::Admission::Seeded, 0, 0, sp) && sp.count == 1 && sp.pieces[0].bucket == 0);
    CHECK(!lh::split(ld::Admission::Continued, seam_us, seam_us, sp));
    CHECK(!lh::split(ld::Admission::Continued, seam_us - ld::MAX_GAP_US - 1, seam_us, sp));
    CHECK(lh::split(ld::Admission::Continued, seam_us - 1, seam_us, sp));
    CHECK(sp.count == 2 && sp.pieces[0].duration_us == 1U && sp.pieces[1].duration_us == 0U);

    // 2. Wire codec roundtrip & tampering checks.
    lh::Data d{};
    d.identity     = {101, 202, 303, 404};
    d.first        = 1000000U;
    d.last         = 1800000000U;
    d.capabilities = ld::CAP_DEFICIT | ld::limiter_mask(ld::LimiterChannel::SilentMode);
    d.lost         = 2;
    d.flags        = lh::WirePartial | lh::WireLoss;
    lh::reset_hour(d.counters);
    d.counters.space_heating_us            = 1500000000ULL;
    d.counters.settled_us                  = 600000000ULL;
    d.counters.deficit_us                  = 300000000ULL;
    d.counters.max_consecutive_deficit_us  = 300000000ULL;
    d.counters.any_limiter_deficit_us      = 200000000ULL;
    d.counters.unthrottled_deficit_us      = 100000000ULL;
    d.counters.limiter_observed_us         = 1500000000ULL;
    d.counters.limiter_complete_us         = 1500000000ULL;
    d.counters.samples                     = 150;
    d.counters.settled_samples             = 60;
    d.counters.deficit_samples             = 30;
    d.counters.min_deviation_tenths        = -34;
    const size_t sm                        = size_t(ld::LimiterChannel::SilentMode);
    d.counters.evaluable_us[sm]            = 1500000000ULL;
    d.counters.active_us[sm]               = 250000000ULL;
    d.counters.evaluable_deficit_us[sm]    = 300000000ULL;
    d.counters.overlap_deficit_us[sm]      = 200000000ULL;
    d.counters.active_samples[sm]          = 25;
    d.counters.overlap_deficit_samples[sm] = 20;

    uint8_t buf[lh::DATA_BYTES]{};
    CHECK(lh::encode_data(d, buf, sizeof(buf)));
    lh::Data decoded{};
    CHECK(lh::decode_data_into(buf, sizeof(buf), decoded));
    CHECK(lh::equal(d.identity, decoded.identity));
    CHECK(decoded.counters.min_deviation_tenths == -34);
    CHECK(lh::same_wire_counters(d.counters, decoded.counters));

    // Tamper version/method byte -> reject.
    buf[0] ^= 1;
    CHECK(!lh::decode_data_into(buf, sizeof(buf), decoded));
    buf[0] ^= 1;
    CHECK(lh::decode_data_into(buf, sizeof(buf), decoded));

    // Tamper flags reserved bit -> reject.
    lh::Data bad = d;
    bad.flags    = 0x80;
    CHECK(!lh::valid_data(bad));

    // Fence roundtrip.
    lh::Fence f{42, {101, 202, 303, 404}, 1, {}};
    uint8_t   fbuf[lh::FENCE_BYTES]{};
    CHECK(lh::encode_fence(f, fbuf, sizeof(fbuf)));
    lh::Fence fdec{};
    CHECK(lh::decode_fence_into(fbuf, sizeof(fbuf), fdec));
    CHECK(fdec.sequence == 42 && fdec.reason == 1 && lh::equal(fdec.identity, f.identity));

    // 3. Payload projection equivalence: project(...) == project_cells(...) and Modbus placeholder.
    struct Meta {
        uint32_t epoch        = 5;
        uint16_t capabilities = ld::CAP_DEFICIT | ld::limiter_mask(ld::LimiterChannel::SilentMode);
        uint16_t flags        = lh::Partial;
        uint16_t dropped      = 1;
        uint8_t  observed_hours = 3;
        bool     confirmed = true, dated = true, partial = true;
        bool     restore_pending = false, persistence_pending = true;
    } meta;
    ld::Totals totals{};
    totals.min_deviation_tenths = INT16_MAX;
    ld::merge(totals, decoded.counters);

    LimitDeficitPayloadFields p1{}, p2{};
    limit_deficit_payload_project(p1, totals, meta);
    lh::CleanTotals clean{};
    lh::reset_clean_totals(clean);
    const ld::Hour* hot[1]{&decoded.counters};
    limit_deficit_payload_project_cells(p2, clean, hot, 1, meta);
    CHECK(std::memcmp(&p1, &p2, sizeof(p1)) == 0);

    std::string nested, flat;
    append_limit_deficit_json(nested, p1, false);
    append_limit_deficit_json(flat, p1, true);
    CHECK(nested.find("\"confirmed\":true") != std::string::npos);
    CHECK(nested.find("\"deficit_s\":300") != std::string::npos);
    CHECK(nested.find("\"min_deviation_c\":-3.4") != std::string::npos);
    CHECK(nested.find("\"silent_mode\":{\"supported\":true") != std::string::npos);
    CHECK(flat.find("\"epoch\":5") != std::string::npos);
    CHECK(flat.find("\"drop_discharge_supported\":0") != std::string::npos);
    CHECK(flat.find("\"silent_mode_overlap_deficit_s\":200") != std::string::npos);

    // Modbus/unconfirmed placeholder MUST have confirmed:false and null metrics, never unthrottled.
    LimitDeficitPayloadFields modbus_placeholder{};
    std::string               modbus_json;
    append_limit_deficit_json(modbus_json, modbus_placeholder, false);
    CHECK(modbus_json.find("\"confirmed\":false") != std::string::npos);
    CHECK(modbus_json.find("\"deficit_s\":null") != std::string::npos);
    CHECK(modbus_json.find("\"unthrottled_deficit_s\":null") != std::string::npos);
    CHECK(modbus_json.find("\"deficit_notice\":null") != std::string::npos);

    // Full 9-channel MQTT payload fits comfortably within mqtt_ha.cpp's 3584-byte reserve.
    LimitDeficitPayloadFields full9 = p1;
    full9.capabilities              = ld::CAP_DEFICIT | 0x01FFu;
    full9.power_limit_steps_mask    = 0x0Fu;
    std::string full9_flat;
    append_limit_deficit_json(full9_flat, full9, true);
    CHECK(full9_flat.size() < 3584);
    CHECK(full9_flat.find("\"power_limit_steps_mask\":15") != std::string::npos);
    for (const char* ch : LIMITER_CHANNEL_IDS)
        CHECK(full9_flat.find(std::string(ch) + "_overlap_deficit_s") != std::string::npos);

    // 4. Continuous >24 h settled deficit clamps current_consecutive_deficit_us at 24 h
    //    and keeps hour-seam split/merge_piece/wire serialization valid without loss().
    {
        const uint16_t caps = ld::CAP_DEFICIT | ld::limiter_mask(ld::LimiterChannel::SilentMode);
        ld::State      st{};
        ld::Hour       delta{};
        ld::Hour       cell_prev{};
        ld::Hour       cell_next{};
        lh::reset_hour(cell_prev);
        lh::reset_hour(cell_next);
        ld::Sample s{};
        s.space_heating_confirmed                         = true;
        s.lwt_tenths                                      = 300;
        s.target_tenths                                   = 340;
        s.limiter[size_t(ld::LimiterChannel::SilentMode)] = ld::Bit::Off;

        // Seed at t = 3595 s and advance in 10 s steps through settling (900 s) + 24 h
        // deficit into hour bucket 25 (90000..93600 s) and across the 93600 s hour seam.
        int64_t   t = 3595000000LL;
        lh::Split sp{};
        CHECK(ld::step(st, delta, t, 1, 2, caps, s, true) == ld::Admission::Seeded);
        CHECK(lh::split(ld::Admission::Seeded, -1, t, sp));

        for (int i = 0; i < 8730; ++i) {
            const int64_t prev_t = t;
            t += 10000000LL;
            lh::reset_hour(delta);
            CHECK(ld::step(st, delta, t, 1, 2, caps, s, true) == ld::Admission::Continued);
            CHECK(lh::split(ld::Admission::Continued, prev_t, t, sp));
            CHECK(lh::valid_delta(delta, sp.interval_us));
            CHECK(delta.max_consecutive_deficit_us <= ld::MAX_CONSECUTIVE_DEFICIT_US);
            ld::Hour scratch{};
            lh::reset_hour(scratch);
            for (size_t idx = 0; idx < sp.count; ++idx) {
                CHECK(lh::merge_piece(scratch, delta, sp, idx));
                if (sp.pieces[idx].bucket == 25) {
                    CHECK(lh::merge_piece(cell_prev, delta, sp, idx));
                }
            }
        }
        CHECK(st.settled);
        CHECK(st.current_consecutive_deficit_us == ld::MAX_CONSECUTIVE_DEFICIT_US);

        while (t < 93595000000LL) {
            const int64_t prev_t = t;
            t += 10000000LL;
            lh::reset_hour(delta);
            CHECK(ld::step(st, delta, t, 1, 2, caps, s, true) == ld::Admission::Continued);
            CHECK(lh::split(ld::Admission::Continued, prev_t, t, sp));
            CHECK(lh::valid_delta(delta, sp.interval_us));
            CHECK(st.current_consecutive_deficit_us == ld::MAX_CONSECUTIVE_DEFICIT_US);
            for (size_t idx = 0; idx < sp.count; ++idx) {
                if (sp.pieces[idx].bucket == 25) {
                    CHECK(lh::merge_piece(cell_prev, delta, sp, idx));
                }
            }
        }
        CHECK(t == 93595000000LL);
        const int64_t prev_t = t;
        t                    = 93605000000LL; // crosses 26 * 3600 s = 93600 s hour seam
        lh::reset_hour(delta);
        CHECK(ld::step(st, delta, t, 1, 2, caps, s, true) == ld::Admission::Continued);
        CHECK(st.current_consecutive_deficit_us == ld::MAX_CONSECUTIVE_DEFICIT_US);
        CHECK(delta.max_consecutive_deficit_us == ld::MAX_CONSECUTIVE_DEFICIT_US);
        CHECK(lh::split(ld::Admission::Continued, prev_t, t, sp));
        CHECK(sp.count == 2);
        CHECK(lh::valid_delta(delta, sp.interval_us));
        CHECK(lh::merge_piece(cell_prev, delta, sp, 0));
        CHECK(lh::merge_piece(cell_next, delta, sp, 1));
        CHECK(cell_prev.max_consecutive_deficit_us == ld::MAX_CONSECUTIVE_DEFICIT_US);
        CHECK(cell_next.max_consecutive_deficit_us == ld::MAX_CONSECUTIVE_DEFICIT_US);

        ld::Hour seam_only_prev{};
        lh::reset_hour(seam_only_prev);
        CHECK(lh::merge_piece(seam_only_prev, delta, sp, 0));
        CHECK(seam_only_prev.max_consecutive_deficit_us ==
              ld::MAX_CONSECUTIVE_DEFICIT_US - 5000000ULL);

        lh::Data data_prev{{1, 2, 3, 4},   cell_prev, 0U, uint32_t(lh::HOUR_US), caps, 0,
                           lh::WirePartial};
        lh::Data data_next{{1, 2, 3, 4}, cell_next, 0U, 5000000U, caps, 0, lh::WirePartial};
        CHECK(lh::valid_data(data_prev));
        CHECK(lh::valid_data(data_next));
        uint8_t  wire[lh::DATA_BYTES]{};
        lh::Data dec{};
        CHECK(lh::encode_data(data_next, wire, sizeof(wire)));
        CHECK(lh::decode_data_into(wire, sizeof(wire), dec));
        CHECK(lh::same_wire_counters(data_next.counters, dec.counters));
        CHECK(dec.counters.max_consecutive_deficit_us == ld::MAX_CONSECUTIVE_DEFICIT_US);
    }
}
