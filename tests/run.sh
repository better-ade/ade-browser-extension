#!/bin/bash
# The verification command (docs/architecture.md): the extension's node tests, some of them in a real Google Chrome, then
# gitleaks over the history. Fails, never skips, when node or Chrome is missing (ADE_TEST_CHROME names another Chrome).
set -u
fail() { echo "FAIL: $*" >&2; exit 1; }
REPO="$(cd "$(dirname "$0")/.." && pwd)"; cd "$REPO" || exit 1
command -v node >/dev/null 2>&1 || fail "node is needed (install Node.js 20 or newer)"
major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null)"
case "$major" in ''|*[!0-9]*) fail "node gave no version" ;; esac
[ "$major" -ge 20 ] || fail "node $major is too old (Node.js 20 or newer)"
node --input-type=module -e 'import { findChrome } from "./extension/test/chrome/chrome.mjs"; try { findChrome(); } catch (e) { console.error(e.message); process.exit(1); }' \
  || fail "Google Chrome is needed: the gate's tests run in it"
command -v openssl >/dev/null 2>&1 || fail "openssl is needed: the gate's tests serve a local https site"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT; out="$T/ext-tests.tap"
# node 22 and newer take the arguments as globs, not a folder: the shell names each test file
node --test --test-reporter=tap extension/test/*.test.mjs >"$out" 2>&1 || { cat "$out" >&2; fail "the extension's node tests failed"; }
# stories BX1, BX2, BX5, BX5a, BX6, BX6a, BX9, BX11, BX12, BX15, BX16 and BX17: each acceptance criterion is one top-level test by that name, and it passed
for name in manifest_is_minimal share_attaches_one_tab badge_shows_driving stop_detaches_at_once closed_or_cancelled_stops \
  cdp_policy_allowlist no_dynamic_code_and_one_cdp_door no_private_key idle_or_lock_stops code_and_hello \
  site_added_only_from_popup share_needs_allowed_origin command_refused_off_list navigate_target_checked redirect_pauses \
  remove_takes_effect_now lists_are_per_hub_and_folder origin_exact guard_needs_no_tabs_permission guard_errors_are_plain \
  snapshot_has_refs_main_frame_only page_text_framed_and_capped snapshot_and_screenshot_use_allowed_cdp title_and_url_masked_before_cut \
  click_hits_centre_of_ref type_inserts_and_submits password_field_refused press_key_table_only select_option_fixed_function \
  navigate_checks_the_list stop_ends_an_act navigation_clears_refs unclickable_and_dialog_refused \
  late_command_not_run mouse_door_only_left_clicks dialog_at_share_refused same_document_navigation_clears_refs \
  refs_go_on_after_restart fixed_function_needs_an_item \
  click_target_checked enter_and_submit_checked hit_test_before_mouse focus_checked_after_focus recheck_before_input \
  flat_tree_checked closed_shadow_checked recheck_after_move act_results_fixed_text only_main_frame_refs \
  pack_builds_zip pack_strips_key pack_refuses_secrets listing_complete privacy_policy_present store_assets_sized \
  gate_same_tab gate_redirects gate_new_tabs gate_service_worker_same_tab gate_exact_origins gate_exact_origins_in_chrome \
  gate_person_browsing gate_before_input gate_recovers gate_recovers_in_chrome gate_cleared gate_cleared_in_chrome \
  gate_words gate_needs_chrome allow_shares_in_one_click \
  any_site_off_by_default any_site_only_from_popup any_site_per_folder any_site_lifts_the_list any_site_browser_rules \
  any_site_off_takes_effect_now any_site_other_guards_stay any_site_popup any_site_words any_site_in_chrome \
  automation_off_by_default automation_only_from_popup automation_per_folder automation_any_site automation_no_idle_stop \
  automation_tabs automation_stop automation_no_passwords automation_popup connects_at_browser_start \
  automation_stop_always_off automation_off_without_a_session automation_popup_no_only_these_sites automation_share_adds_no_site \
  trust_only_from_popup untrusted_opens_nothing trusted_gets_own_tab own_tab_checked_before_shared no_site_no_tab \
  stop_holds stop_while_a_folder_is_picked idle_then_back trust_is_per_hub_and_folder listing_says_so own_tab_in_chrome \
  group_holds_agent_tabs group_gone_after group_is_optional pointer_shows_clicks overlay_changes_nothing \
  overlay_gone_after listing_says_shown; do
  grep -qE "^ok [0-9]+ - $name\$" "$out" || { cat "$out" >&2; fail "no passing extension test named $name"; }
done
grep -qE "^# fail 0$" "$out" || { cat "$out" >&2; fail "the extension's node tests report failures"; }
grep -qE "^# (skipped|todo|cancelled) [1-9]" "$out" && { cat "$out" >&2; fail "an extension test was skipped, todo or cancelled"; }
grep -qE "# (SKIP|TODO)" "$out" && { cat "$out" >&2; fail "an extension test was skipped or todo"; }
echo "ok    extension tests ($(grep -cE '^ok [0-9]+ - ' "$out") top-level)"
if command -v gitleaks >/dev/null 2>&1; then
  gitleaks git --no-banner --redact --config .gitleaks.toml . >"$T/gl" 2>&1 || { cat "$T/gl" >&2; fail "gitleaks found a secret"; }
  echo "ok    gitleaks"
else echo "--    gitleaks not installed: no history scan"; fi
echo ok
