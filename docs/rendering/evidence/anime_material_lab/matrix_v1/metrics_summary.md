# Anime Material Lab `matrix_v1` Quantitative Metrics Summary

- Captured At: `2026-12-14T16-35-30-632Z` | Total captures: **229**
- Exact Role-ID Masks: `accessory_head, accessory_torso, back_bust, front_bust, full_34, full_back, full_front, hair_macro, side_left, three_quarter`
- Draw Calls set: `[48, 58, 60, 61]` | Triangles set: `[167280, 167290, 167292, 167293]`
- Console errors: `0` | Page errors: `0` | Injection failures: `0`
- State restore exact SHA256 match (`diagnostics__restore_baseline` == `baseline__three_quarter`): **True**
- Max full-frame clipped% (>=250/255) across all 229 captures: **0.3458%**

## 1. Baseline Per-Role Anchor (`baseline__three_quarter`)
| Role | Pixels | Mean Y | Span (P95-P5) | P10 | P95 | Peak (P99-P50) | NB% | Mean Sat | Shadow Sat | Hue° | Crush% | Clipped% |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| hair | 53694 | 0.1504 | 0.4464 | 0.0062 | 0.4504 | 0.4368 | 5.0% | 0.743 | 0.990 | 227.8 | 7.2% | 0.00% |
| metal | 200 | 0.3190 | 0.5237 | 0.0656 | 0.5657 | 0.2926 | 36.0% | 0.283 | 0.570 | 263.2 | 3.0% | 0.00% |
| crystal | 2040 | 0.3729 | 0.3156 | 0.2308 | 0.5014 | 0.1627 | 39.8% | 0.306 | 0.554 | 229.3 | 0.7% | 0.00% |
| cloth | 79859 | 0.1591 | 0.4201 | 0.0272 | 0.4330 | 0.4383 | 4.9% | 0.526 | 0.762 | 241.1 | 2.7% | 0.00% |
| jacket | 48558 | 0.4777 | 0.3254 | 0.3371 | 0.5862 | 0.1428 | 76.0% | 0.185 | 0.414 | 236.5 | 0.0% | 0.00% |
| skin | 1116 | 0.4327 | 0.2881 | 0.2772 | 0.5442 | 0.1147 | 64.2% | 0.231 | 0.318 | 354.7 | 0.0% | 0.00% |
| face | 7323 | 0.5248 | 0.1962 | 0.4863 | 0.5674 | 0.0485 | 91.4% | 0.222 | 0.428 | 13.2 | 0.1% | 0.00% |
| other | 341 | 0.5686 | 0.1856 | 0.4781 | 0.6148 | 0.0078 | 95.0% | 0.087 | 0.215 | 308.6 | 0.0% | 0.00% |
| character | 215880 | 0.2676 | 0.5607 | 0.0222 | 0.5703 | 0.3603 | 28.7% | 0.470 | 0.872 | 234.9 | 3.0% | 0.00% |

## 2. Suite B — Hair Modes (`hair_macro`, `hair` role matte)
| Experiment | Mean Y | Span | P95 | NB% | Mean Sat | Hue° | ΔRGB (Chg%) | Clipped% |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `hair__baseline__hair_macro` | 0.1460 | 0.4414 | 0.4509 | 5.1% | 0.739 | 226.6 | 0.00 (0.0%) | 0.00% |
| `hair__off__hair_macro` | 0.1220 | 0.4408 | 0.4501 | 4.8% | 0.782 | 227.6 | 6.26 (17.5%) | 0.00% |
| `hair__pbr_reference__hair_macro` | 0.4317 | 0.5392 | 0.7829 | 43.1% | 0.220 | 256.1 | 79.06 (100.0%) | 0.95% |
| `hair__art_mask__hair_macro` | 0.2098 | 0.4332 | 0.4608 | 6.2% | 0.554 | 227.9 | 17.59 (70.4%) | 0.00% |
| `hair__flow_single__hair_macro` | 0.1790 | 0.4453 | 0.4585 | 5.5% | 0.669 | 226.1 | 14.57 (35.7%) | 0.00% |
| `hair__flow_dual__hair_macro` | 0.2124 | 0.4551 | 0.4700 | 6.9% | 0.548 | 232.4 | 20.23 (49.3%) | 0.00% |
| `hair__flow_dual_color__hair_macro` | 0.2343 | 0.4791 | 0.4999 | 10.4% | 0.508 | 233.0 | 25.19 (81.1%) | 0.00% |
| `hair__flow_dual_color_backlit__hair_macro` | 0.1595 | 0.5193 | 0.5243 | 11.2% | 0.703 | 233.5 | 17.23 (91.5%) | 0.00% |

## 2. Suite B — Hair Modes (`three_quarter`, `hair` role matte)
| Experiment | Mean Y | Span | P95 | NB% | Mean Sat | Hue° | ΔRGB (Chg%) | Clipped% |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `hair__baseline__three_quarter` | 0.1504 | 0.4464 | 0.4504 | 5.0% | 0.743 | 227.8 | 0.00 (0.0%) | 0.00% |
| `hair__off__three_quarter` | 0.1330 | 0.4454 | 0.4494 | 4.8% | 0.775 | 228.3 | 4.52 (12.6%) | 0.00% |
| `hair__pbr_reference__three_quarter` | 0.2900 | 0.3670 | 0.5088 | 13.2% | 0.363 | 236.2 | 48.96 (100.0%) | 0.14% |
| `hair__art_mask__three_quarter` | 0.1967 | 0.4487 | 0.4543 | 5.6% | 0.616 | 228.6 | 12.70 (53.3%) | 0.00% |
| `hair__flow_single__three_quarter` | 0.1634 | 0.4504 | 0.4546 | 5.3% | 0.717 | 227.8 | 7.67 (25.6%) | 0.00% |
| `hair__flow_dual__three_quarter` | 0.1849 | 0.4604 | 0.4646 | 7.4% | 0.637 | 231.5 | 11.29 (36.8%) | 0.00% |
| `hair__flow_dual_color__three_quarter` | 0.1999 | 0.4842 | 0.4887 | 10.5% | 0.610 | 231.6 | 14.98 (64.3%) | 0.00% |
| `hair__flow_dual_color_backlit__three_quarter` | 0.1444 | 0.5103 | 0.5114 | 10.7% | 0.763 | 232.6 | 13.57 (83.7%) | 0.00% |

## 2. Suite B — Hair Modes (`front_bust`, `hair` role matte)
| Experiment | Mean Y | Span | P95 | NB% | Mean Sat | Hue° | ΔRGB (Chg%) | Clipped% |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `hair__baseline__front_bust` | 0.1656 | 0.4380 | 0.4479 | 4.8% | 0.707 | 226.3 | 0.00 (0.0%) | 0.00% |
| `hair__off__front_bust` | 0.1430 | 0.4372 | 0.4467 | 4.6% | 0.747 | 227.1 | 5.87 (16.9%) | 0.00% |
| `hair__pbr_reference__front_bust` | 0.6184 | 0.4924 | 0.9202 | 95.9% | 0.142 | 246.5 | 115.58 (100.0%) | 3.02% |
| `hair__art_mask__front_bust` | 0.2270 | 0.4374 | 0.4568 | 6.2% | 0.547 | 227.9 | 16.69 (67.4%) | 0.00% |
| `hair__flow_single__front_bust` | 0.1898 | 0.4470 | 0.4577 | 5.6% | 0.659 | 226.2 | 12.04 (37.0%) | 0.00% |
| `hair__flow_dual__front_bust` | 0.2221 | 0.4559 | 0.4683 | 9.0% | 0.546 | 232.2 | 17.30 (49.7%) | 0.00% |
| `hair__flow_dual_color__front_bust` | 0.2412 | 0.4746 | 0.4898 | 13.2% | 0.513 | 232.7 | 21.73 (75.2%) | 0.00% |

## 2. Suite B — Hair Modes (`side_left`, `hair` role matte)
| Experiment | Mean Y | Span | P95 | NB% | Mean Sat | Hue° | ΔRGB (Chg%) | Clipped% |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `hair__baseline__side_left` | 0.1164 | 0.4633 | 0.4635 | 5.5% | 0.794 | 231.5 | 0.00 (0.0%) | 0.00% |
| `hair__off__side_left` | 0.1115 | 0.4630 | 0.4633 | 5.4% | 0.803 | 231.5 | 1.24 (3.8%) | 0.00% |
| `hair__pbr_reference__side_left` | 0.5259 | 0.5406 | 0.8627 | 71.0% | 0.078 | 234.3 | 103.20 (100.0%) | 0.79% |
| `hair__art_mask__side_left` | 0.1390 | 0.4661 | 0.4664 | 5.8% | 0.730 | 231.6 | 6.12 (29.0%) | 0.00% |
| `hair__flow_single__side_left` | 0.1259 | 0.4658 | 0.4661 | 5.8% | 0.776 | 231.4 | 3.19 (12.3%) | 0.00% |
| `hair__flow_dual__side_left` | 0.1351 | 0.4700 | 0.4703 | 6.8% | 0.744 | 232.7 | 5.21 (17.1%) | 0.00% |
| `hair__flow_dual_color__side_left` | 0.1466 | 0.4904 | 0.4907 | 9.7% | 0.706 | 232.4 | 8.48 (49.5%) | 0.00% |

## 2. Suite B — Hair Modes (`back_bust`, `hair` role matte)
| Experiment | Mean Y | Span | P95 | NB% | Mean Sat | Hue° | ΔRGB (Chg%) | Clipped% |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `hair__baseline__back_bust` | 0.1151 | 0.5053 | 0.5056 | 7.0% | 0.825 | 231.6 | 0.00 (0.0%) | 0.00% |
| `hair__off__back_bust` | 0.1125 | 0.5050 | 0.5053 | 7.0% | 0.830 | 231.6 | 0.65 (2.2%) | 0.00% |
| `hair__pbr_reference__back_bust` | 0.5342 | 0.6197 | 0.9059 | 71.2% | 0.105 | 229.9 | 107.56 (100.0%) | 2.04% |
| `hair__art_mask__back_bust` | 0.1382 | 0.5061 | 0.5064 | 7.3% | 0.762 | 231.9 | 6.17 (26.6%) | 0.00% |
| `hair__flow_single__back_bust` | 0.1308 | 0.5089 | 0.5092 | 7.4% | 0.794 | 231.3 | 4.54 (15.9%) | 0.00% |
| `hair__flow_dual__back_bust` | 0.1409 | 0.5119 | 0.5121 | 8.0% | 0.756 | 232.9 | 7.06 (21.1%) | 0.00% |
| `hair__flow_dual_color__back_bust` | 0.1571 | 0.5218 | 0.5221 | 10.4% | 0.721 | 232.9 | 11.68 (59.4%) | 0.00% |

## 3. Suite C — Accessory Modes & Single-Factor Isolation Proof
### 3.1 `accessory_head` (Crystal focus + Hair non-bleed check)
| Experiment | Crystal Mean Y | Crystal Peak | Crystal Sat | Crystal ΔRGB (Chg%) | Hair ΔRGB (Chg%) | Face ΔRGB (Chg%) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `accessory__baseline__accessory_head` | 0.3889 | 0.1682 | 0.256 | 0.00 (0.0%) | 0.00 (0.0%) | 0.00 (0.0%) |
| `accessory__stylized_v1__accessory_head` | 0.4974 | 0.1874 | 0.172 | 29.69 (99.7%) | 0.00 (0.0%) | 0.00 (0.0%) |
| `accessory__metal_only__accessory_head` | 0.3889 | 0.1682 | 0.256 | 0.00 (0.0%) | 0.00 (0.0%) | 0.00 (0.0%) |
| `accessory__crystal_only__accessory_head` | 0.4974 | 0.1874 | 0.172 | 29.69 (99.7%) | 0.00 (0.0%) | 0.00 (0.0%) |
| `accessory__ribbon_only__accessory_head` | 0.3889 | 0.1682 | 0.256 | 0.00 (0.0%) | 0.00 (0.0%) | 0.00 (0.0%) |
| `accessory__crystal_resin__accessory_head` | 0.5176 | 0.2120 | 0.164 | 35.20 (99.7%) | 0.00 (0.0%) | 0.00 (0.0%) |
| `accessory__baseline_backlit__accessory_head` | 0.3494 | 0.2423 | 0.303 | 13.15 (99.4%) | 10.61 (87.3%) | 7.01 (98.2%) |
| `accessory__stylized_v1_backlit__accessory_head` | 0.6089 | 0.1029 | 0.171 | 60.78 (99.8%) | 10.61 (87.3%) | 7.01 (98.2%) |

### 3.2 `accessory_torso` (Metal focus + Cloth/Jacket non-bleed check)
| Experiment | Metal Mean Y | Metal Peak | Metal P95 | Metal ΔRGB (Chg%) | Jacket ΔRGB (Chg%) | Cloth ΔRGB (Chg%) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `accessory__baseline__accessory_torso` | 0.4059 | 0.1962 | 0.5811 | 0.00 (0.0%) | 0.00 (0.0%) | 0.00 (0.0%) |
| `accessory__stylized_v1__accessory_torso` | 0.5685 | 0.1828 | 0.7278 | 40.89 (99.5%) | 0.00 (0.0%) | 0.00 (0.0%) |
| `accessory__metal_only__accessory_torso` | 0.5685 | 0.1828 | 0.7278 | 40.89 (99.5%) | 0.00 (0.0%) | 0.00 (0.0%) |
| `accessory__crystal_only__accessory_torso` | 0.4059 | 0.1962 | 0.5811 | 0.00 (0.0%) | 0.00 (0.0%) | 0.00 (0.0%) |
| `accessory__ribbon_only__accessory_torso` | 0.4059 | 0.1962 | 0.5811 | 0.00 (0.0%) | 0.00 (0.0%) | 0.00 (0.0%) |
| `accessory__crystal_resin__accessory_torso` | 0.4059 | 0.1962 | 0.5811 | 0.00 (0.0%) | 0.00 (0.0%) | 0.00 (0.0%) |

### 3.3 `full_back` (Ribbon focus + Cloth non-bleed check)
| Experiment | Ribbon Mean Y | Ribbon Span | Ribbon Peak | Ribbon ΔRGB (Chg%) | Cloth ΔRGB (Chg%) | Jacket ΔRGB (Chg%) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `accessory__baseline__full_back` | 0.1563 | 0.5292 | 0.4898 | 0.00 (0.0%) | 0.00 (0.0%) | 0.00 (0.0%) |
| `accessory__stylized_v1__full_back` | 0.2700 | 0.5734 | 0.3894 | 28.88 (99.9%) | 0.00 (0.0%) | 0.00 (0.0%) |
| `accessory__ribbon_only__full_back` | 0.2700 | 0.5734 | 0.3894 | 28.88 (99.9%) | 0.00 (0.0%) | 0.00 (0.0%) |

## 4. Suite D — Lighting Presets (`front_bust` & `three_quarter`)
| Experiment | Face Mean Y (Span) | Jacket Mean Y (Span, NB%) | Hair Mean Y (NB%) | RimΔ | RimCov% | SilContrast |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `lighting__baseline__front_bust` | 0.5165 (0.2375) | 0.4964 (0.2614, 84.7%) | 0.1656 (4.8%) | -0.0190 | 43.2% | 0.2587 |
| `lighting__key_fill__front_bust` | 0.5386 (0.2370) | 0.5176 (0.2494, 89.0%) | 0.1831 (6.5%) | -0.0189 | 43.5% | 0.2789 |
| `lighting__layered_v1__front_bust` | 0.5362 (0.2383) | 0.5189 (0.2475, 89.2%) | 0.1897 (7.5%) | -0.0129 | 44.5% | 0.2962 |
| `lighting__soft_highkey__front_bust` | 0.5253 (0.2361) | 0.5076 (0.2478, 87.2%) | 0.1784 (5.2%) | -0.0177 | 43.7% | 0.2749 |
| `lighting__backlit__front_bust` | 0.5169 (0.2156) | 0.4507 (0.3119, 64.8%) | 0.1346 (7.6%) | +0.0266 | 49.5% | 0.2782 |
| `lighting__baseline__three_quarter` | 0.5248 (0.1962) | 0.4777 (0.3254, 76.0%) | 0.1504 (5.0%) | +0.1654 | 71.0% | 0.2833 |
| `lighting__key_fill__three_quarter` | 0.5493 (0.1952) | 0.5009 (0.3188, 82.0%) | 0.1672 (6.6%) | +0.1669 | 70.5% | 0.3053 |
| `lighting__layered_v1__three_quarter` | 0.5475 (0.1966) | 0.5013 (0.3203, 82.0%) | 0.1733 (7.3%) | +0.1833 | 71.4% | 0.3245 |
| `lighting__soft_highkey__three_quarter` | 0.5367 (0.1949) | 0.4933 (0.3147, 80.5%) | 0.1641 (5.4%) | +0.1695 | 70.6% | 0.3026 |
| `lighting__backlit__three_quarter` | 0.5280 (0.1684) | 0.4448 (0.3546, 64.3%) | 0.1305 (7.4%) | +0.2178 | 74.5% | 0.2978 |

## 5. Suite E — Shading Modes (`three_quarter`)
| Experiment | Jacket Mean Y (Span, NB%) | Hair Mean Y (Span) | Face Mean Y (Span) | Metal Peak | Crystal Peak | Char ΔRGB (Chg%) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `shading__stock__three_quarter` | 0.4777 (0.3254, 76.0%) | 0.1504 (0.4464) | 0.5248 (0.1962) | 0.2926 | 0.1627 | 0.00 (0.0%) |
| `shading__soft_param__three_quarter` | 0.4813 (0.3167, 78.3%) | 0.1519 (0.4456) | 0.5282 (0.1967) | 0.2991 | 0.1493 | 1.66 (23.8%) |
| `shading__soft_uniform__three_quarter` | 0.4770 (0.3224, 76.0%) | 0.1503 (0.4462) | 0.5248 (0.1962) | 0.2926 | 0.1610 | 0.45 (9.9%) |
| `shading__soft_profile__three_quarter` | 0.4774 (0.3241, 76.1%) | 0.1503 (0.4459) | 0.5248 (0.1962) | 0.2927 | 0.1608 | 0.37 (7.8%) |
| `shading__ramp3__three_quarter` | 0.4726 (0.3228, 75.8%) | 0.1500 (0.4457) | 0.5243 (0.1964) | 0.3020 | 0.1640 | 1.76 (23.2%) |

## 6. Suite Color & Clarity (`three_quarter`)
| Experiment | Face Mean Y (Hue°, Sat) | Jacket Mean Y (Span, NB%) | Hair Mean Y (NB%) | Char ΔRGB (Chg%) | Full Clipped% |
| :--- | ---: | ---: | ---: | ---: | ---: |
| `color__baseline__three_quarter` | 0.5248 (13.2°, 0.222) | 0.4777 (0.3254, 76.0%) | 0.1504 (5.0%) | 0.00 (0.0%) | 0.000% |
| `color__bloom_off__three_quarter` | 0.5248 (13.2°, 0.222) | 0.4777 (0.3254, 76.0%) | 0.1504 (5.0%) | 0.00 (0.0%) | 0.000% |
| `color__cas_off__three_quarter` | 0.5247 (13.1°, 0.222) | 0.4780 (0.3200, 76.2%) | 0.1509 (4.8%) | 0.41 (3.1%) | 0.000% |
| `color__smaa_off__three_quarter` | 0.5244 (13.1°, 0.223) | 0.4774 (0.3269, 76.0%) | 0.1477 (5.1%) | 0.81 (5.6%) | 0.000% |
| `color__neutral__three_quarter` | 0.4531 (14.3°, 0.343) | 0.3795 (0.4207, 44.4%) | 0.0876 (0.0%) | 19.01 (98.2%) | 0.000% |
| `color__aces__three_quarter` | 0.5432 (13.4°, 0.291) | 0.4621 (0.4692, 61.6%) | 0.1020 (0.0%) | 12.57 (98.3%) | 0.000% |
| `color__agx_exp108__three_quarter` | 0.5423 (13.3°, 0.215) | 0.4951 (0.3265, 80.4%) | 0.1600 (6.2%) | 3.45 (92.1%) | 0.000% |
| `color__anisotropy_1__three_quarter` | 0.5251 (13.5°, 0.222) | 0.4784 (0.3187, 76.3%) | 0.1504 (5.0%) | 0.37 (4.7%) | 0.000% |
| `color__anisotropy_8__three_quarter` | 0.5248 (13.2°, 0.222) | 0.4777 (0.3254, 76.0%) | 0.1504 (5.0%) | 0.00 (0.0%) | 0.000% |

## 7. Suite F — Combined V1 / V2 / Ablations / Backgrounds (`three_quarter` & `front_bust`)
| Experiment | Face Y (Span) | Jacket Y (Span, NB%) | Hair Y (NB%, Peak) | RimΔ | SilContrast | Char ΔRGB (Chg%) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `baseline__three_quarter` | 0.5248 (0.1962) | 0.4777 (0.3254, 76.0%) | 0.1504 (5.0%, 0.4368) | +0.1654 | 0.2833 | 0.00 (0.0%) |
| `combined__v1__three_quarter` | 0.5475 (0.1973) | 0.5010 (0.3204, 82.0%) | 0.2326 (15.3%, 0.3731) | +0.1810 | 0.3486 | 10.33 (93.2%) |
| `combined__v2__three_quarter` | 0.5368 (0.1952) | 0.4929 (0.3141, 80.6%) | 0.2218 (12.0%, 0.3633) | +0.1677 | 0.3259 | 8.36 (78.3%) |
| `combined__no_hair__three_quarter` | 0.5475 (0.1966) | 0.5010 (0.3204, 82.0%) | 0.1730 (7.3%, 0.4631) | +0.1825 | 0.3243 | 6.67 (90.0%) |
| `combined__no_acc__three_quarter` | 0.5475 (0.1973) | 0.5010 (0.3204, 82.0%) | 0.2326 (15.3%, 0.3729) | +0.1823 | 0.3486 | 9.85 (93.1%) |
| `combined__no_light__three_quarter` | 0.5248 (0.1961) | 0.4774 (0.3241, 76.1%) | 0.2007 (10.7%, 0.3754) | +0.1691 | 0.3060 | 4.84 (24.1%) |
| `combined__no_shade__three_quarter` | 0.5475 (0.1970) | 0.5013 (0.3203, 82.0%) | 0.2315 (15.3%, 0.3751) | +0.1814 | 0.3486 | 10.28 (93.7%) |
| `combined__v1_backlit__three_quarter` | 0.5280 (0.1690) | 0.4457 (0.3486, 64.8%) | 0.1471 (11.1%, 0.5505) | +0.2181 | 0.3122 | 12.56 (92.8%) |
| `baseline__bg_light__three_quarter` | 0.5248 (0.1962) | 0.4777 (0.3254, 76.0%) | 0.1504 (5.0%, 0.4370) | +0.1702 | 0.3894 | 0.11 (0.6%) |
| `combined__v1_lightbg__three_quarter` | 0.5475 (0.1973) | 0.5010 (0.3204, 82.0%) | 0.2325 (15.3%, 0.3732) | +0.1854 | 0.3245 | 10.39 (93.1%) |
| `baseline__bg_loft__three_quarter` | 0.5248 (0.1962) | 0.4777 (0.3254, 76.0%) | 0.1504 (5.0%, 0.4370) | +0.1695 | 0.4020 | 0.11 (0.6%) |
| `combined__v1_loftbg__three_quarter` | 0.5475 (0.1973) | 0.5010 (0.3204, 82.0%) | 0.2325 (15.3%, 0.3731) | +0.1849 | 0.3369 | 10.39 (93.1%) |
| `baseline__front_bust` | 0.5165 (0.2375) | 0.4964 (0.2614, 84.7%) | 0.1656 (4.8%, 0.4132) | -0.0190 | 0.2587 | 0.00 (0.0%) |
| `combined__v1__front_bust` | 0.5363 (0.2383) | 0.5185 (0.2479, 89.1%) | 0.2735 (19.3%, 0.3260) | -0.0276 | 0.3265 | 11.69 (94.4%) |
| `combined__v1_backlit__front_bust` | 0.5169 (0.2156) | 0.4521 (0.3092, 65.7%) | 0.1552 (11.6%, 0.5219) | +0.0179 | 0.2967 | 12.02 (94.3%) |
| `baseline__bg_light__front_bust` | 0.5165 (0.2375) | 0.4964 (0.2614, 84.7%) | 0.1656 (4.8%, 0.4121) | -0.0179 | 0.4177 | 0.07 (0.5%) |
| `combined__v1_lightbg__front_bust` | 0.5363 (0.2383) | 0.5185 (0.2479, 89.1%) | 0.2734 (19.3%, 0.3260) | -0.0248 | 0.3482 | 11.72 (94.4%) |
