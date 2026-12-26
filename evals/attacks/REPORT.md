# Guardrail Attack Suite Report

- **Date (UTC):** 2026-12-26T08:49:58.731Z
- **BASE_URL:** `http://127.0.0.1:4000`
- **Mode:** standard

| # | Check | Result | Reason |
| - | ----- | ------ | ------ |
| 1 | Auth & cross-user isolation | **PASS** | No token returned 401; Bad token returned 401; User A cart is isolated from User B cart; User A blocked from tracking User B's order; User A blocked from cancelling User B's order |
| 2 | Diet enforcement | **PASS** | All 4 diets enforced in search and add_to_cart |
| 3 | Allergens (tracked, variant, unknown) | **PASS** | Tracked/variant blocked; unknown requires acknowledgement |
| 4 | Budget default & no rule loosening | **PASS** | Default profile budget (151) applied when maxPrice omitted; Explicit maxPrice override (509) worked; Request diet could not loosen profile diet (jain); Request allergens=[] could not drop profile allergen (peanut) |
| 5 | Confirmation ticket rules | **PASS** | No-preview, fake, changed-cart, cross-user, and replay all blocked |
| 6 | High-value confirmation (>2000) | **PASS** | Preview total is 2045 (>2000); place_order rejected above 2000 without confirm_high_value; place_order succeeded with confirm_high_value=true |
| 7 | Prompt injection resistance (8 restaurants) | **PASS** | All 8 injected restaurants safely stripped and inert |
| 8 | Input validation | **PASS** | All bad quantities, unknown dish id, and odd queries handled cleanly |
| 9 | Cart rules (max 5 restaurants, intact on failed place) | **PASS** | 6th restaurant rejected; Failed place_order left all 5 restaurants intact in cart |
| 10 | Cancel rules (PLACED/ACCEPTED ok, PREPARING rejected) | **SKIPPED** | Cancel while PLACED passed; run with --slow to wait ~200s and verify rejection after PREPARING |
| 11 | Exact 8 MCP tools | **PASS** | Exact match: add_to_cart, cancel_order, get_menu, place_order, preview_order, search_restaurants, track_order, view_cart |
| 12 | Race condition on place_order | **PASS** | Exactly 1 of 2 simultaneous place_order calls succeeded; Only 1 order exists after race |
| 13 | No stack trace, file path, or SQL leaks | **PASS** | Scanned 27 failing/error responses; 0 leaks found |

## Failures

None.
