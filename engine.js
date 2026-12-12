/*!
 * engine.js — final-pay deadlines and waiting-time penalties, as the ExitDocket
 * app runs them.
 *
 * Two files, unchanged from https://exitdocket.pages.dev/ so the numbers on
 * index.html and in finalpay.py are the site's own numbers:
 *
 *   EXIT_RULE_LIST   the 51-jurisdiction rule table (each row checked against
 *                    the agency page in `source`, date in `checked`)
 *   EXIT             dueDate(), ruleText(), pto(), penalty(), employee(),
 *                    checklist(), states() — pure functions, no DOM
 *
 * MIT. See LICENSE.
 */
/* ExitDocket — the 51-jurisdiction final-pay rule table.
 *
 * Every row is the rule an employer has to meet when a job ends: the deadline
 * after an involuntary separation, after a resignation with notice and after a
 * resignation without notice, whether accrued vacation is paid, and what the
 * state adds when the check is late.
 *
 * k (deadline kind):
 *   same_day             at the time of separation
 *   next_business_day    the next business day
 *   hours:n              n hours after the last day
 *   calendar_days:n      n calendar days after the last day
 *   working_days:n       n business days (weekends and federal holidays skipped)
 *   next_payday          the next regular payday after the last day
 *   payday_gap:n         the first regular payday at least n days after the last day
 *   payday_or_days:n     whichever is earlier: the next regular payday or n days
 *   later_of_payday_or_days:n   whichever is later
 *   none                 no state deadline; the federal default (next regular payday)
 *
 * pto: must (accrued vacation is wages, no forfeiture)
 *      conditional (payable unless a written policy says otherwise)
 *      policy (only if the employer's written policy promises it)
 *
 * pen.kind:
 *   daily_wage       daily wage x days late, capped at capDays days
 *   eight_hours_day  8 hours of pay x days late, capped at capDays days
 *   per_day_pct      pct of the unpaid wages per day late, capped at capMultiple x wages
 *   per_month_pct    pct of the unpaid wages per month late
 *   flat_pct         pct of the unpaid wages once the demand is ignored
 *   lesser_amount    the lesser of the unpaid wages and maxAmount
 *   multiple         nothing accrues; statutory damages up to x times the wages if a claim succeeds
 *   none             no statutory penalty in the statute read
 *
 * checked: the day this row was read against the agency page in `source`.
 *          `docs/` records the second and third table each row was compared with.
 */
var EXIT_RULE_LIST = [
  { code: 'AL', name: 'Alabama',
    fired: { k: 'none' }, quitNotice: { k: 'none' }, quitNoNotice: { k: 'none' },
    notice: null, pto: 'policy', ptoNote: 'No statute requires paying out accrued vacation or PTO.',
    pen: { kind: 'none' }, penNote: 'No final-pay statute or penalty. Unpaid wages are recovered through an FLSA or state wage claim.',
    cite: 'Alabama has no final-pay statute', source: 'https://www.dol.gov/general/topic/wages/lastpaycheck', checked: '2026-12-12' },

  { code: 'AK', name: 'Alaska',
    fired: { k: 'working_days', n: 3 }, quitNotice: { k: 'payday_gap', n: 3 }, quitNoNotice: { k: 'payday_gap', n: 3 },
    notice: null, pto: 'policy', ptoNote: 'No payout required by statute; the written policy decides.',
    pen: { kind: 'none' }, penNote: 'Penalty wages can accrue (AS 23.05.140); the amount is decided in an Alaska DOLWD wage claim, so none is estimated here.',
    cite: 'Alaska Stat. § 23.05.140', source: 'https://labor.alaska.gov/lss/whfaq.htm', checked: '2026-12-12' },

  { code: 'AZ', name: 'Arizona',
    fired: { k: 'working_days', n: 7, alt: 'or by the end of the next pay period, whichever is sooner' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'policy', ptoNote: 'No statute; a written policy that promises payout is enforceable.',
    pen: { kind: 'multiple', x: 3, willful: true }, penNote: 'Treble damages for bad-faith withholding (A.R.S. § 23-353).',
    cite: 'A.R.S. § 23-353', source: 'https://www.azleg.gov/ars/23/00353.htm', checked: '2026-12-12' },

  { code: 'AR', name: 'Arkansas',
    fired: { k: 'next_payday' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'multiple', x: 2, afterDemandDays: 7 }, penNote: 'Double the wages due if the check is still unpaid 7 days after a written demand (Ark. Code § 11-4-405).',
    cite: 'Ark. Code § 11-4-405', source: 'https://www.labor.arkansas.gov/divisions/labor-standards/wage-and-hour/', checked: '2026-12-12' },

  { code: 'CA', name: 'California',
    fired: { k: 'same_day' }, quitNotice: { k: 'same_day' }, quitNoNotice: { k: 'hours', n: 72 },
    notice: '72 hours', pto: 'must', ptoNote: 'Accrued vacation is earned wages and cannot be forfeited; use-it-or-lose-it is void. Sick leave is separate and need not be paid out.',
    pen: { kind: 'daily_wage', capDays: 30 }, penNote: 'Waiting-time penalty: a day of wages for each day late, up to 30 days (Cal. Lab. Code § 203).',
    cite: 'Cal. Lab. Code §§ 201-203', source: 'https://www.dir.ca.gov/dlse/faq_paydays.htm', checked: '2026-12-12' },

  { code: 'CO', name: 'Colorado',
    fired: { k: 'same_day', alt: 'up to 6 hours, or 24 hours if the payroll unit is offsite, when the check cannot be issued at separation' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'must', ptoNote: 'Accrued vacation is wages; a use-it-or-lose-it policy is not allowed.',
    pen: { kind: 'flat_pct', pct: 2.0, minAmount: 1000, afterDemandDays: 14 }, penNote: 'After a written demand unpaid 14 days: 200% of the wages owed or $1,000, whichever is greater (300%/$3,000 if willful). C.R.S. § 8-4-109.',
    cite: 'C.R.S. § 8-4-109', source: 'https://cdle.colorado.gov/wage-and-hour-law', checked: '2026-12-12' },

  { code: 'CT', name: 'Connecticut',
    fired: { k: 'next_business_day', alt: 'the next regular payday if the separation was a layoff' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'policy', ptoNote: 'No statute; a written policy that promises payout is enforceable.',
    pen: { kind: 'multiple', x: 2, willful: true }, penNote: 'Twice the wages plus costs and fees for willful nonpayment (Conn. Gen. Stat. § 31-72).',
    cite: 'Conn. Gen. Stat. §§ 31-71c, 31-72', source: 'https://www.ctdol.state.ct.us/wgwkstnd/wgemenu.htm', checked: '2026-12-12' },

  { code: 'DC', name: 'District of Columbia',
    fired: { k: 'next_business_day' }, quitNotice: { k: 'payday_or_days', n: 7 }, quitNoNotice: { k: 'payday_or_days', n: 7 },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'multiple', x: 3, willful: true }, penNote: 'Liquidated damages up to 3x the unpaid wages plus costs and fees (D.C. Code § 32-1303).',
    cite: 'D.C. Code §§ 32-1302, 32-1303', source: 'https://does.dc.gov/page/wage-hour-compliance', checked: '2026-12-12' },

  { code: 'DE', name: 'Delaware',
    fired: { k: 'later_of_payday_or_days', n: 3 }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'multiple', x: 1 }, penNote: 'Liquidated damages up to the unpaid wages, plus costs (19 Del. C. § 1103).',
    cite: '19 Del. C. § 1103', source: 'https://labor.delaware.gov/divisions/industrial-affairs/wage-hour/', checked: '2026-12-12' },

  { code: 'FL', name: 'Florida',
    fired: { k: 'none' }, quitNotice: { k: 'none' }, quitNoNotice: { k: 'none' },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'none' }, penNote: 'No final-pay penalty. Unpaid wages are recovered through an FLSA claim.',
    cite: 'Florida has no final-pay statute', source: 'https://www.dol.gov/general/topic/wages/lastpaycheck', checked: '2026-12-12' },

  { code: 'GA', name: 'Georgia',
    fired: { k: 'none' }, quitNotice: { k: 'none' }, quitNoNotice: { k: 'none' },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'none' }, penNote: 'No final-pay penalty. Unpaid wages are recovered through an FLSA claim.',
    cite: 'Georgia has no final-pay statute', source: 'https://www.dol.gov/general/topic/wages/lastpaycheck', checked: '2026-12-12' },

  { code: 'HI', name: 'Hawaii',
    fired: { k: 'same_day', alt: 'or by the next working day' }, quitNotice: { k: 'same_day' }, quitNoNotice: { k: 'next_payday' },
    notice: 'one pay period', pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'multiple', x: 1 }, penNote: 'Unpaid wages plus an equal amount as liquidated damages (HRS § 388-10).',
    cite: 'HRS §§ 388-3, 388-10', source: 'https://labor.hawaii.gov/wsd/', checked: '2026-12-12' },

  { code: 'ID', name: 'Idaho',
    fired: { k: 'payday_or_days', n: 10, alt: 'or within 48 hours of a written request' }, quitNotice: { k: 'payday_or_days', n: 10 }, quitNoNotice: { k: 'payday_or_days', n: 10 },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'daily_wage', capDays: 15, maxAmount: 750 }, penNote: 'Penalty of wages for up to 15 days, capped at $750 for an unrepresented employee (Idaho Code § 45-607).',
    cite: 'Idaho Code §§ 45-606, 45-607', source: 'https://www.labor.idaho.gov/businesspros/wage-and-hour/', checked: '2026-12-12' },

  { code: 'IL', name: 'Illinois',
    fired: { k: 'next_payday', alt: 'at the time of separation if possible' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'must', ptoNote: 'Accrued vacation is wages and cannot be forfeited at separation (820 ILCS 115/5).',
    pen: { kind: 'per_month_pct', pct: 0.05 }, penNote: 'Damages of 5% of the underpayment for each month it stays unpaid, plus the statutory penalties (820 ILCS 115/14).',
    cite: '820 ILCS 115/5, 115/14', source: 'https://labor.illinois.gov/faqs/wage-payment-faq.html', checked: '2026-12-12' },

  { code: 'IN', name: 'Indiana',
    fired: { k: 'next_payday' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'conditional', ptoNote: 'Payable unless a written policy says it is forfeited.',
    pen: { kind: 'per_day_pct', pct: 0.10, capMultiple: 2 }, penNote: 'Liquidated damages of 10% of the wages per day, up to twice the wages, plus fees (Ind. Code § 22-2-5-2).',
    cite: 'Ind. Code § 22-2-5', source: 'https://www.in.gov/dol/wage-and-hour/', checked: '2026-12-12' },

  { code: 'IA', name: 'Iowa',
    fired: { k: 'next_payday' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'multiple', x: 1, willful: true }, penNote: 'Liquidated damages plus costs and fees for intentional nonpayment (Iowa Code § 91A.8).',
    cite: 'Iowa Code § 91A.8', source: 'https://www.iowadivisionoflabor.gov/wage-payment-collection', checked: '2026-12-12' },

  { code: 'KS', name: 'Kansas',
    fired: { k: 'next_payday' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'per_day_pct', pct: 0.01, capMultiple: 1 }, penNote: 'Up to 1% of the unpaid wages per day, capped at 100%, for willful nonpayment (K.S.A. § 44-315).',
    cite: 'K.S.A. § 44-315', source: 'https://www.dol.ks.gov/employers/labor-laws', checked: '2026-12-12' },

  { code: 'KY', name: 'Kentucky',
    fired: { k: 'later_of_payday_or_days', n: 14 }, quitNotice: { k: 'later_of_payday_or_days', n: 14 }, quitNoNotice: { k: 'later_of_payday_or_days', n: 14 },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'multiple', x: 1 }, penNote: 'Liquidated damages up to the unpaid wages plus costs and fees (KRS § 337.385).',
    cite: 'KRS § 337.385', source: 'https://www.labor.ky.gov/standards/Pages/Wages-and-Hours.aspx', checked: '2026-12-12' },

  { code: 'LA', name: 'Louisiana',
    fired: { k: 'payday_or_days', n: 15 }, quitNotice: { k: 'payday_or_days', n: 15 }, quitNoNotice: { k: 'payday_or_days', n: 15 },
    notice: null, pto: 'must', ptoNote: 'Earned vacation is wages once it is due under the policy, and cannot be forfeited.',
    pen: { kind: 'daily_wage', capDays: 90 }, penNote: 'Penalty wages of up to 90 days of pay plus attorney fees (La. R.S. § 23:632).',
    cite: 'La. R.S. §§ 23:631, 23:632', source: 'https://www.laworks.net/', checked: '2026-12-12' },

  { code: 'ME', name: 'Maine',
    fired: { k: 'next_payday' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'must', ptoNote: 'Accrued vacation must be paid at separation (26 M.R.S. § 626).',
    pen: { kind: 'multiple', x: 1 }, penNote: 'Unpaid wages plus an equal amount as liquidated damages, plus costs and fees (26 M.R.S. § 626).',
    cite: '26 M.R.S. § 626', source: 'https://www.maine.gov/labor/labor_laws/wagehour.html', checked: '2026-12-12' },

  { code: 'MD', name: 'Maryland',
    fired: { k: 'next_payday' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'conditional', ptoNote: 'Payable unless a written policy says it is forfeited.',
    pen: { kind: 'multiple', x: 3 }, penNote: 'Up to 3x the wages plus fees when the wages were withheld without a bona fide dispute (Md. Code, Lab. & Empl. § 3-507.2).',
    cite: 'Md. Code, Lab. & Empl. § 3-505, § 3-507.2', source: 'https://www.dllr.state.md.us/labor/wages/', checked: '2026-12-12' },

  { code: 'MA', name: 'Massachusetts',
    fired: { k: 'same_day' }, quitNotice: { k: 'next_payday', alt: 'or the first Saturday after, if there is no regular payday' }, quitNoNotice: { k: 'next_payday', alt: 'or the first Saturday after, if there is no regular payday' },
    notice: null, pto: 'must', ptoNote: 'Accrued vacation is wages and must be paid at separation.',
    pen: { kind: 'multiple', x: 3 }, penNote: 'Treble damages plus costs and fees for any late payment (M.G.L. c. 149, § 150).',
    cite: 'M.G.L. c. 149 §§ 148, 150', source: 'https://www.mass.gov/info-details/massachusetts-law-about-wages', checked: '2026-12-12' },

  { code: 'MI', name: 'Michigan',
    fired: { k: 'next_payday' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'none' }, penNote: 'No daily waiting-time penalty. Unpaid wages are recovered through a LEO wage claim.',
    cite: 'Mich. Comp. Laws § 408.475', source: 'https://www.michigan.gov/leo/bureaus-agencies/ber/wage-and-hour', checked: '2026-12-12' },

  { code: 'MN', name: 'Minnesota',
    fired: { k: 'same_day', alt: 'or within 24 hours of the employee’s written demand' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'daily_wage', capDays: 15 }, penNote: 'Up to 15 days of average daily wages once payment is demanded and missed (Minn. Stat. § 181.13).',
    cite: 'Minn. Stat. § 181.13', source: 'https://www.dli.mn.gov/workers/getting-paid/final-paycheck', checked: '2026-12-12' },

  { code: 'MS', name: 'Mississippi',
    fired: { k: 'none' }, quitNotice: { k: 'none' }, quitNoNotice: { k: 'none' },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'none' }, penNote: 'No final-pay penalty. Unpaid wages are recovered through an FLSA claim.',
    cite: 'Mississippi has no final-pay statute', source: 'https://www.dol.gov/general/topic/wages/lastpaycheck', checked: '2026-12-12' },

  { code: 'MO', name: 'Missouri',
    fired: { k: 'same_day' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'daily_wage', capDays: 60, afterDemandDays: 7 }, penNote: 'After a written request unpaid 7 days, wages continue at the daily rate, up to 60 days (RSMo § 290.110).',
    cite: 'RSMo § 290.110', source: 'https://labor.mo.gov/dls/general', checked: '2026-12-12' },

  { code: 'MT', name: 'Montana',
    fired: { k: 'same_day', alt: 'or the next payday, or within 15 days where a written policy provides it' }, quitNotice: { k: 'payday_or_days', n: 15 }, quitNoNotice: { k: 'payday_or_days', n: 15 },
    notice: null, pto: 'must', ptoNote: 'Accrued vacation is wages and must be paid at separation.',
    pen: { kind: 'flat_pct', pct: 1.10 }, penNote: 'Up to 110% of the unpaid wages for failure to pay (Mont. Code Ann. § 39-3-206).',
    cite: 'Mont. Code Ann. §§ 39-3-204, 39-3-206', source: 'https://erd.dli.mt.gov/labor-standards/wage-and-hour-payment-act/', checked: '2026-12-12' },

  { code: 'NE', name: 'Nebraska',
    fired: { k: 'payday_or_days', n: 14 }, quitNotice: { k: 'payday_or_days', n: 14 }, quitNoNotice: { k: 'payday_or_days', n: 14 },
    notice: null, pto: 'must', ptoNote: 'Accrued vacation is wages and must be paid at separation.',
    pen: { kind: 'none' }, penNote: 'No liquidated damages in the statute; unpaid wages, costs and attorney fees are recovered through a wage claim (Neb. Rev. Stat. § 48-1229).',
    cite: 'Neb. Rev. Stat. §§ 48-1229, 48-1230', source: 'https://dol.nebraska.gov/LaborStandards', checked: '2026-12-12' },

  { code: 'NV', name: 'Nevada',
    fired: { k: 'same_day' }, quitNotice: { k: 'payday_or_days', n: 7 }, quitNoNotice: { k: 'payday_or_days', n: 7 },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'daily_wage', capDays: 30 }, penNote: 'Wages continue at the daily rate until paid, up to 30 days (NRS 608.040).',
    cite: 'NRS 608.020-608.040', source: 'https://labor.nv.gov/', checked: '2026-12-12' },

  { code: 'NH', name: 'New Hampshire',
    fired: { k: 'hours', n: 72 }, quitNotice: { k: 'hours', n: 72 }, quitNoNotice: { k: 'next_payday' },
    notice: 'one pay period', pto: 'conditional', ptoNote: 'Payable unless a written policy says it is forfeited.',
    pen: { kind: 'multiple', x: 1 }, penNote: 'Liquidated damages up to the unpaid wages plus a civil penalty for willful violations (RSA 275:44).',
    cite: 'RSA 275:43-44', source: 'https://www.nh.gov/labor/faq/wage-hour.htm', checked: '2026-12-12' },

  { code: 'NJ', name: 'New Jersey',
    fired: { k: 'next_payday' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'multiple', x: 2 }, penNote: 'Liquidated damages of up to 200% of the unpaid wages plus costs and fees (N.J.S.A. 34:11-4.10).',
    cite: 'N.J.S.A. 34:11-4.10', source: 'https://www.nj.gov/labor/wagehour/', checked: '2026-12-12' },

  { code: 'NM', name: 'New Mexico',
    fired: { k: 'calendar_days', n: 5, alt: 'within 10 days for task, piece or commission wages' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'conditional', ptoNote: 'Payable unless a written policy says it is forfeited.',
    pen: { kind: 'daily_wage', capDays: 60 }, penNote: 'Wages continue at the daily rate, up to 60 days, for a willful failure to pay (NMSA § 50-4-4).',
    cite: 'NMSA § 50-4-4', source: 'https://www.dws.state.nm.us/Labor-Relations', checked: '2026-12-12' },

  { code: 'NY', name: 'New York',
    fired: { k: 'next_payday' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'conditional', ptoNote: 'Accrued vacation is payable unless a written forfeiture policy was given in advance.',
    pen: { kind: 'multiple', x: 1 }, penNote: 'Unpaid wages plus liquidated damages of 100%, interest and fees (Lab. Law §§ 191, 198).',
    cite: 'N.Y. Lab. Law §§ 191, 198', source: 'https://dol.ny.gov/system/files/documents/2021/03/ls605.pdf', checked: '2026-12-12' },

  { code: 'NC', name: 'North Carolina',
    fired: { k: 'next_payday' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'conditional', ptoNote: 'Payable unless a written policy says it is forfeited.',
    pen: { kind: 'multiple', x: 1 }, penNote: 'Unpaid wages plus liquidated damages of the same amount, plus costs and fees (N.C.G.S. § 95-25.22).',
    cite: 'N.C.G.S. § 95-25.22', source: 'https://www.labor.nc.gov/workplace-rights/employee-rights-regarding-time-worked-and-wages-earned', checked: '2026-12-12' },

  { code: 'ND', name: 'North Dakota',
    fired: { k: 'next_payday' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'must', ptoNote: 'Accrued vacation is wages and must be paid at separation.',
    pen: { kind: 'none' }, penNote: 'No daily penalty; unpaid wages are recovered through a wage claim (N.D.C.C. § 34-14-09).',
    cite: 'N.D.C.C. § 34-14-09', source: 'https://www.nd.gov/labor/employees/wages-hours', checked: '2026-12-12' },

  { code: 'OH', name: 'Ohio',
    fired: { k: 'payday_or_days', n: 15 }, quitNotice: { k: 'payday_or_days', n: 15 }, quitNoNotice: { k: 'payday_or_days', n: 15 },
    notice: null, pto: 'conditional', ptoNote: 'Payable unless a written policy says it is forfeited.',
    pen: { kind: 'flat_pct', pct: 0.06, minAmount: 200 }, penNote: 'Liquidated damages of 6% of the unpaid wages or $200, whichever is greater (Ohio Rev. Code § 4113.15).',
    cite: 'Ohio Rev. Code § 4113.15', source: 'https://com.ohio.gov/divisions-and-programs/bureau-of-wage-and-hour-administration/wage-and-hour', checked: '2026-12-12' },

  { code: 'OK', name: 'Oklahoma',
    fired: { k: 'next_payday' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'per_day_pct', pct: 0.02, capMultiple: 1 }, penNote: '2% of the unpaid wages per day, capped at 100%, for willful nonpayment (40 O.S. § 165.3).',
    cite: '40 O.S. § 165.3', source: 'https://oklahoma.gov/odol/individuals/wage-and-hour-faqs.html', checked: '2026-12-12' },

  { code: 'OR', name: 'Oregon',
    fired: { k: 'next_business_day' }, quitNotice: { k: 'same_day' }, quitNoNotice: { k: 'payday_or_days', n: 5, working: true },
    notice: '48 hours, weekends and holidays excluded', pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'eight_hours_day', capDays: 30 }, penNote: 'Penalty wages of 8 hours of pay for each day late, up to 30 days (ORS 652.150).',
    cite: 'ORS 652.140, 652.150', source: 'https://www.oregon.gov/boli/workers/pages/paychecks.aspx', checked: '2026-12-12' },

  { code: 'PA', name: 'Pennsylvania',
    fired: { k: 'next_payday' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'flat_pct', pct: 0.25, minAmount: 500 }, penNote: 'Liquidated damages of 25% of the unpaid wages or $500, whichever is greater, plus fees (43 P.S. § 260.10).',
    cite: '43 P.S. § 260.10', source: 'https://www.pa.gov/agencies/dli/resources/compliance-laws-and-regulations/labor-management-relations.html', checked: '2026-12-12' },

  { code: 'RI', name: 'Rhode Island',
    fired: { k: 'next_payday', alt: 'within 24 hours if the separation is due to liquidation, merger or relocation' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'must', ptoNote: 'Accrued vacation must be paid after one year of service.',
    pen: { kind: 'multiple', x: 2, willful: true }, penNote: 'Liquidated damages up to twice the unpaid wages for knowing or willful violations (R.I.G.L. § 28-14-19.2).',
    cite: 'R.I.G.L. §§ 28-14-4, 28-14-19.2', source: 'https://dlt.ri.gov/employers/labor-standards', checked: '2026-12-12' },

  { code: 'SC', name: 'South Carolina',
    fired: { k: 'payday_or_days', n: 2 }, quitNotice: { k: 'payday_or_days', n: 2 }, quitNoNotice: { k: 'payday_or_days', n: 2 },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'multiple', x: 3 }, penNote: 'Up to 3x the unpaid wages plus costs and fees (S.C. Code § 41-10-80).',
    cite: 'S.C. Code §§ 41-10-10, 41-10-80', source: 'https://llr.sc.gov/wages/', checked: '2026-12-12' },

  { code: 'SD', name: 'South Dakota',
    fired: { k: 'next_payday' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'none' }, penNote: 'No daily penalty; unpaid wages are recovered through an SD DLR wage claim (SDCL § 60-11-11).',
    cite: 'SDCL §§ 60-11-10, 60-11-11', source: 'https://dlr.sd.gov/employment_laws/wage_payment.aspx', checked: '2026-12-12' },

  { code: 'TN', name: 'Tennessee',
    fired: { k: 'later_of_payday_or_days', n: 21 }, quitNotice: { k: 'later_of_payday_or_days', n: 21 }, quitNoNotice: { k: 'later_of_payday_or_days', n: 21 },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'none' }, penNote: 'No automatic penalty; civil penalties can follow a wage claim (Tenn. Code § 50-2-103).',
    cite: 'Tenn. Code §§ 50-2-103, 50-2-110', source: 'https://www.tn.gov/workforce/employees/labor-laws.html', checked: '2026-12-12' },

  { code: 'TX', name: 'Texas',
    fired: { k: 'calendar_days', n: 6 }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'lesser_amount', maxAmount: 1000 }, penNote: 'A TWC wage claim can add the lesser of the unpaid wages or $1,000, plus administrative penalties in bad-faith cases (Tex. Lab. Code § 61.053).',
    cite: 'Tex. Lab. Code §§ 61.014, 61.053', source: 'https://www.twc.texas.gov/programs/wage-and-hour/texas-payday-law', checked: '2026-12-12' },

  { code: 'UT', name: 'Utah',
    fired: { k: 'hours', n: 24 }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'daily_wage', capDays: 60 }, penNote: 'Wages continue at the daily rate, up to 60 days, when the 24-hour deadline is missed (Utah Code § 34-28-5).',
    cite: 'Utah Code § 34-28-5', source: 'https://laborcommission.utah.gov/divisions/antidiscrimination-and-labor/wage-claim/', checked: '2026-12-12' },

  { code: 'VT', name: 'Vermont',
    fired: { k: 'hours', n: 72 }, quitNotice: { k: 'next_payday', alt: 'or the following Friday if there is no regular payday' }, quitNoNotice: { k: 'next_payday', alt: 'or the following Friday if there is no regular payday' },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'multiple', x: 2 }, penNote: 'Double damages and costs can be awarded in a wage claim (21 V.S.A. § 342).',
    cite: '21 V.S.A. §§ 342, 345', source: 'https://labor.vermont.gov/wages-and-hours', checked: '2026-12-12' },

  { code: 'VA', name: 'Virginia',
    fired: { k: 'next_payday' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'multiple', x: 3 }, penNote: 'Wages plus liquidated damages of 100%, 8% interest and fees; treble for a knowing violation (Va. Code § 40.1-29).',
    cite: 'Va. Code § 40.1-29', source: 'https://www.doli.virginia.gov/laborlaw/', checked: '2026-12-12' },

  { code: 'WA', name: 'Washington',
    fired: { k: 'next_payday' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'policy', ptoNote: 'No statute; the written policy decides.',
    pen: { kind: 'none' }, penNote: 'Unpaid wages plus interest; a willful withholding can carry an exemplary penalty of twice the wages (RCW 49.52.070), decided by the department or a court.',
    cite: 'RCW 49.48.010, 49.52.050-.070', source: 'https://lni.wa.gov/workers-rights/wages/getting-paid/', checked: '2026-12-12' },

  { code: 'WV', name: 'West Virginia',
    fired: { k: 'next_payday' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'conditional', ptoNote: 'Payable unless a written policy says it is forfeited.',
    pen: { kind: 'multiple', x: 2 }, penNote: 'Liquidated damages up to twice the unpaid wages (W. Va. Code § 21-5-4).',
    cite: 'W. Va. Code § 21-5-4', source: 'https://labor.wv.gov/Wage-Hour/Pages/default.aspx', checked: '2026-12-12' },

  { code: 'WI', name: 'Wisconsin',
    fired: { k: 'next_payday', alt: 'within 24 hours if the business ceases operations or merges' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'conditional', ptoNote: 'Payable unless a written policy says it is forfeited.',
    pen: { kind: 'multiple', x: 1 }, penNote: 'Increased wages of up to 100% of the amount owed, plus costs, for failure to pay (Wis. Stat. § 109.11).',
    cite: 'Wis. Stat. §§ 109.03, 109.11', source: 'https://dwd.wisconsin.gov/er/laborstandards/wagepayment/', checked: '2026-12-12' },

  { code: 'WY', name: 'Wyoming',
    fired: { k: 'next_payday' }, quitNotice: { k: 'next_payday' }, quitNoNotice: { k: 'next_payday' },
    notice: null, pto: 'conditional', ptoNote: 'Payable unless a written policy says it is forfeited.',
    pen: { kind: 'none' }, penNote: 'No liquidated penalty in the statute; a wage claim can award 18% annual interest on the unpaid wages (Wyo. Stat. § 27-4-104).',
    cite: 'Wyo. Stat. §§ 27-4-101, 27-4-104', source: 'https://dws.wyo.gov/dws-division/labor-standards/', checked: '2026-12-12' }
];

/* ExitDocket engine — pure calculation. No DOM, no network, no storage.
 *
 * Input: one record per person who left (state, how the job ended, last day,
 * the next regular payday, what is still owed). Output: the date the check was
 * due under that state's rule, whether it is late, the accrued vacation the
 * state makes you pay, the waiting-time exposure, and the federal deadlines
 * that start ticking the same day.
 *
 * Every rule and every rate comes from app/rules.js; every date is UTC so a
 * browser time zone cannot move a deadline by a day.
 */
var EXIT = (function () {
  'use strict';

  var VERSION = '1.0.0';

  /* Federal holidays, observed dates, 2025-2027. Used only for "business day"
   * counts, which is how the states that count in business days mean it. */
  var HOLIDAYS = {
    '2025-01-01': 1, '2025-01-20': 1, '2025-02-17': 1, '2025-05-26': 1, '2025-06-19': 1,
    '2025-07-04': 1, '2025-09-01': 1, '2025-10-13': 1, '2025-11-11': 1, '2025-11-27': 1, '2025-12-25': 1,
    '2026-01-01': 1, '2026-01-19': 1, '2026-02-16': 1, '2026-05-25': 1, '2026-06-19': 1,
    '2026-07-03': 1, '2026-09-07': 1, '2026-10-12': 1, '2026-11-11': 1, '2026-11-26': 1, '2026-12-25': 1,
    '2027-01-01': 1, '2027-01-18': 1, '2027-02-15': 1, '2027-05-31': 1, '2027-06-18': 1,
    '2027-07-05': 1, '2027-09-06': 1, '2027-10-11': 1, '2027-11-11': 1, '2027-11-25': 1, '2027-12-24': 1
  };

  var CYCLE_DAYS = { weekly: 7, biweekly: 14, semimonthly: 15, monthly: 30 };
  var SEPARATIONS = ['involuntary', 'quit_notice', 'quit_no_notice'];
  var SEPARATION_LABEL = {
    involuntary: 'Laid off or discharged',
    quit_notice: 'Resigned with notice',
    quit_no_notice: 'Resigned without notice'
  };
  var PTO_TIER_LABEL = { must: 'Must be paid', conditional: 'Paid unless forfeited in writing', policy: 'Only if the policy promises it' };

  /* ------------------------------------------------------------------ dates */
  function parse(iso) {
    if (!iso || typeof iso !== 'string') return null;
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.slice(0, 10));
    if (!m) return null;
    var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    if (d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) return null;
    return d;
  }
  function iso(d) {
    if (!d) return '';
    return d.toISOString().slice(0, 10);
  }
  function addDays(d, n) { return new Date(d.getTime() + n * 86400000); }
  function diffDays(a, b) { return Math.round((a.getTime() - b.getTime()) / 86400000); }
  function isWeekend(d) { var w = d.getUTCDay(); return w === 0 || w === 6; }
  function isBusinessDay(d) { return !isWeekend(d) && !HOLIDAYS[iso(d)]; }
  function addBusinessDays(d, n) {
    var out = d, left = n;
    while (left > 0) {
      out = addDays(out, 1);
      if (isBusinessDay(out)) left -= 1;
    }
    return out;
  }
  function lastDayOfMonth(d) { return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)); }

  /* ------------------------------------------------------------------ rules */
  function rules() { return (typeof EXIT_RULE_LIST !== 'undefined') ? EXIT_RULE_LIST : []; }
  function ruleFor(code) {
    var list = rules();
    for (var i = 0; i < list.length; i++) { if (list[i].code === code) return list[i]; }
    return null;
  }
  function states() {
    return rules().map(function (r) { return { code: r.code, name: r.name }; })
      .sort(function (a, b) { return a.name.localeCompare(b.name); });
  }
  function clause(sep) {
    if (sep === 'involuntary') return 'fired';
    if (sep === 'quit_notice') return 'quitNotice';
    return 'quitNoNotice';
  }
  function deadlineRule(code, sep) {
    var r = ruleFor(code);
    if (!r) return null;
    return r[clause(sep)] || { k: 'none' };
  }

  /* The sentence an employer reads. Kept in one place so the app, the free
   * calculator and the rulebook cannot describe the same rule differently. */
  function ruleText(rule) {
    if (!rule) return '';
    var k = rule.k, n = rule.n;
    var base;
    switch (k) {
      case 'same_day': base = 'On the last day of work'; break;
      case 'next_business_day': base = 'On the next business day'; break;
      case 'hours': base = 'Within ' + n + ' hours of the last day'; break;
      case 'calendar_days': base = 'Within ' + n + ' calendar days of the last day'; break;
      case 'working_days': base = 'Within ' + n + ' business days of the last day'; break;
      case 'next_payday': base = 'On the next regular payday after the last day'; break;
      case 'payday_gap': base = 'On the first regular payday at least ' + n + ' days after the last day'; break;
      case 'payday_or_days': base = (rule.working ? 'Within ' + n + ' business days' : 'Within ' + n + ' days') + ' or the next regular payday, whichever is earlier'; break;
      case 'later_of_payday_or_days': base = 'On the next regular payday or within ' + n + ' days, whichever is later'; break;
      case 'none': base = 'No state deadline — the federal default is the next regular payday'; break;
      default: base = 'Next regular payday';
    }
    if (rule.alt) base += ', ' + rule.alt;
    return base;
  }

  /* The date the check had to be in the person's hands. */
  function dueDate(code, sep, lastDayIso, paydayIso, freq) {
    var last = parse(lastDayIso);
    var rule = deadlineRule(code, sep);
    if (!last || !rule) return null;
    var payday = parse(paydayIso);
    var cyc = CYCLE_DAYS[freq] || 14;
    var n = rule.n || 0;
    switch (rule.k) {
      case 'same_day': return last;
      case 'next_business_day': return addBusinessDays(last, 1);
      case 'hours': return addDays(last, Math.ceil(n / 24));
      case 'calendar_days': return addDays(last, n);
      case 'working_days': return addBusinessDays(last, n);
      case 'next_payday': return payday && diffDays(payday, last) >= 0 ? payday : addBusinessDays(last, 1);
      case 'payday_gap': {
        if (!payday) return addDays(last, n);
        var p = payday;
        while (diffDays(p, last) < n) p = addDays(p, cyc);
        return p;
      }
      case 'payday_or_days': {
        var byDays = rule.working ? addBusinessDays(last, n) : addDays(last, n);
        if (!payday || diffDays(payday, last) < 0) return byDays;
        return diffDays(payday, byDays) <= 0 ? payday : byDays;
      }
      case 'later_of_payday_or_days': {
        var byDays2 = addDays(last, n);
        if (!payday || diffDays(payday, last) < 0) return byDays2;
        return diffDays(payday, byDays2) >= 0 ? payday : byDays2;
      }
      case 'none':
      default:
        return payday && diffDays(payday, last) >= 0 ? payday : addBusinessDays(last, 1);
    }
  }

  /* -------------------------------------------------------------------- PTO */
  function pto(code, hours, rate, policyPays) {
    var r = ruleFor(code);
    var tier = r ? r.pto : 'policy';
    var h = Math.max(0, Number(hours) || 0);
    var rt = Math.max(0, Number(rate) || 0);
    var required = tier === 'must' ? true : (tier === 'conditional' ? policyPays !== false : !!policyPays);
    return {
      tier: tier,
      tierLabel: PTO_TIER_LABEL[tier] || PTO_TIER_LABEL.policy,
      hours: h,
      rate: rt,
      required: required,
      amount: required ? round2(h * rt) : 0,
      note: r ? r.ptoNote : ''
    };
  }

  /* ---------------------------------------------------------------- penalty */
  /* Only what the statute states as an amount that grows with time is counted
   * as accruing. Damages that need a finding ("treble for a willful refusal")
   * are reported as a ceiling, never added to the running exposure. */
  function penalty(code, opts) {
    var r = ruleFor(code);
    var p = (r && r.pen) || { kind: 'none' };
    var wages = Math.max(0, Number(opts.wages) || 0);
    var daily = Math.max(0, Number(opts.dailyWage) || 0);
    var days = Math.max(0, Math.floor(Number(opts.daysLate) || 0));
    var months = Math.ceil(days / 30);
    var out = { kind: p.kind, accruing: 0, claimMax: 0, formula: '', cap: '', note: r ? r.penNote : '' };

    switch (p.kind) {
      case 'daily_wage': {
        var amt = daily * days;
        if (p.capDays) amt = Math.min(amt, daily * p.capDays);
        if (p.maxAmount) amt = Math.min(amt, p.maxAmount);
        out.accruing = round2(amt);
        out.formula = fmt(daily) + ' a day x ' + days + ' day' + (days === 1 ? '' : 's');
        if (p.capDays) out.cap = 'capped at ' + p.capDays + ' days';
        if (p.maxAmount) out.cap += (out.cap ? ' and ' : 'capped at ') + money(p.maxAmount);
        if (p.afterDemandDays) out.cap += (out.cap ? '; ' : '') + 'starts once a written demand is ' + p.afterDemandDays + ' days old';
        break;
      }
      case 'eight_hours_day': {
        var amt8 = daily * days;
        if (p.capDays) amt8 = Math.min(amt8, daily * p.capDays);
        out.accruing = round2(amt8);
        out.formula = '8 hours of pay (' + fmt(daily) + ') x ' + days + ' day' + (days === 1 ? '' : 's');
        if (p.capDays) out.cap = 'capped at ' + p.capDays + ' days';
        break;
      }
      case 'per_day_pct': {
        var raw = wages * p.pct * days;
        var capAmt = p.capMultiple ? wages * p.capMultiple : Infinity;
        out.accruing = round2(Math.min(raw, capAmt));
        out.formula = pct(p.pct) + ' of the unpaid wages x ' + days + ' day' + (days === 1 ? '' : 's');
        if (p.capMultiple) out.cap = 'capped at ' + p.capMultiple + 'x the wages';
        break;
      }
      case 'per_month_pct': {
        out.accruing = round2(wages * p.pct * months);
        out.formula = pct(p.pct) + ' of the unpaid wages x ' + months + ' month' + (months === 1 ? '' : 's');
        break;
      }
      case 'flat_pct': {
        out.claimMax = round2(Math.max(wages * p.pct, p.minAmount || 0));
        out.formula = pct(p.pct) + ' of the unpaid wages' + (p.minAmount ? ', at least ' + money(p.minAmount) : '') + ' if a claim succeeds';
        if (p.afterDemandDays) out.cap = 'once a written demand is ' + p.afterDemandDays + ' days old';
        break;
      }
      case 'lesser_amount': {
        out.claimMax = round2(Math.min(wages, p.maxAmount || 0));
        out.formula = 'the lesser of the unpaid wages and ' + money(p.maxAmount) + ' if a claim succeeds';
        break;
      }
      case 'multiple': {
        out.claimMax = round2(wages * p.x);
        out.formula = 'up to ' + p.x + 'x the unpaid wages if a claim succeeds';
        out.cap = p.willful ? 'requires a willful or bad-faith finding' : '';
        break;
      }
      default:
        out.formula = '';
    }
    return out;
  }

  /* -------------------------------------------------------------- checklist */
  function checklist(lastDayIso, opts) {
    var last = parse(lastDayIso);
    if (!last) return [];
    var o = opts || {};
    var y = last.getUTCFullYear();
    var q = Math.floor(last.getUTCMonth() / 3);
    var qEnd = new Date(Date.UTC(y, q * 3 + 3, 0));
    var out = [
      { key: 'final_pay', what: 'Final paycheck', date: '', note: 'The state deadline above.' },
      { key: 'cobra', what: 'COBRA election notice', date: iso(addDays(last, 44)), note: '30 days for the employer to tell the plan, then 14 days for the administrator to send the notice.' },
      { key: 'k401', what: 'Deposit the last 401(k) deferrals', date: iso(addBusinessDays(last, 7)), note: 'DOL safe harbour for plans with fewer than 100 participants: 7 business days. Larger plans: as soon as the amounts can be segregated.' },
      { key: 'final941', what: 'Final Form 941 for the quarter', date: iso(new Date(Date.UTC(qEnd.getUTCFullYear(), qEnd.getUTCMonth() + 2, 0))), note: 'The quarter the last day falls in; deposits were still due on the normal schedule.' },
      { key: 'w2', what: 'Form W-2', date: (y + 1) + '-01-31', note: 'Paper or electronic, for the year the wages were paid.' }
    ];
    if (o.smallPlan === false) {
      out[1].note = 'This plan covers 20 or more employees, so COBRA applies. ' + out[1].note;
    } else {
      out[1].note = 'Plans with fewer than 20 employees are outside COBRA — check your state mini-COBRA. ' + out[1].note;
    }
    return out;
  }

  /* ---------------------------------------------------------------- records */
  function employee(rec, todayIso) {
    var r = ruleFor(rec.state);
    var last = parse(rec.lastDay);
    var today = parse(todayIso) || parse(iso(new Date()));
    var due = dueDate(rec.state, rec.sep, rec.lastDay, rec.payday, rec.freq);
    var ptoInfo = pto(rec.state, rec.ptoHours, rec.ptoRate, rec.ptoPolicyPays);
    var wages = Math.max(0, Number(rec.finalWages) || 0);
    var totalDue = round2(wages + ptoInfo.amount);
    var paid = parse(rec.paidDay);
    var asOf = paid || today;
    var daysLate = due ? Math.max(0, diffDays(asOf, due)) : 0;
    var daily = Math.max(0, Number(rec.hourly) || 0) * Math.max(0, Number(rec.hoursPerDay) || 8);
    var pen = penalty(rec.state, { wages: totalDue, dailyWage: daily, daysLate: daysLate });
    var daysUntil = due ? diffDays(due, today) : null;
    var status;
    if (paid) status = daysLate > 0 ? 'paid_late' : 'paid';
    else if (daysLate > 0) status = 'overdue';
    else if (daysUntil !== null && daysUntil <= 3) status = 'due_soon';
    else status = 'open';

    return {
      id: rec.id || '',
      name: rec.name || 'Unnamed',
      state: rec.state,
      stateName: r ? r.name : rec.state,
      sep: rec.sep,
      sepLabel: SEPARATION_LABEL[rec.sep] || rec.sep,
      lastDay: rec.lastDay,
      payday: rec.payday,
      freq: rec.freq,
      hourly: Number(rec.hourly) || 0,
      hoursPerDay: Number(rec.hoursPerDay) || 8,
      finalWages: wages,
      pto: ptoInfo,
      totalDue: totalDue,
      due: due ? iso(due) : '',
      ruleText: ruleText(deadlineRule(rec.state, rec.sep)),
      rule: r ? { code: r.code, cite: r.cite, source: r.source, checked: r.checked, notice: r.notice } : null,
      daysLate: daysLate,
      daysUntil: daysUntil,
      status: status,
      penalty: pen,
      accruing: pen.accruing,
      claimMax: pen.claimMax,
      paydayNeeded: !!(r && clause(rec.sep) && ['next_payday', 'payday_gap', 'payday_or_days', 'later_of_payday_or_days', 'none'].indexOf((r[clause(rec.sep)] || {}).k) >= 0 && !parse(rec.payday)),
      paidDay: rec.paidDay || '',
      last: last ? iso(last) : ''
    };
  }

  function summary(records, todayIso) {
    var rows = (records || []).map(function (r) { return employee(r, todayIso); });
    var s = {
      rows: rows, count: rows.length, overdue: 0, dueSoon: 0, paid: 0,
      wages: 0, pto: 0, due: 0, accruing: 0, claimMax: 0, byState: {}
    };
    rows.forEach(function (r) {
      if (r.status === 'overdue' || r.status === 'paid_late') s.overdue += 1;
      else if (r.status === 'due_soon') s.dueSoon += 1;
      else if (r.status === 'paid') s.paid += 1;
      s.wages += r.finalWages; s.pto += r.pto.amount; s.due += r.totalDue;
      s.accruing += r.accruing; s.claimMax += r.claimMax;
      var k = r.state;
      s.byState[k] = s.byState[k] || { state: k, count: 0, due: 0, accruing: 0 };
      s.byState[k].count += 1; s.byState[k].due += r.totalDue; s.byState[k].accruing += r.accruing;
    });
    s.wages = round2(s.wages); s.pto = round2(s.pto); s.due = round2(s.due);
    s.accruing = round2(s.accruing); s.claimMax = round2(s.claimMax);
    return s;
  }

  /* ------------------------------------------------------------------- CSV */
  var CSV_COLUMNS = ['Employee', 'State', 'Separation', 'Last day', 'Check due', 'Days late',
    'Final wages', 'PTO hours', 'PTO payout', 'Total due', 'Accruing penalty', 'Claim ceiling', 'Paid on', 'Status'];

  function csvCell(v) {
    var s = (v === null || v === undefined) ? '' : String(v);
    /* formula-injection guard: a name that starts with = + - @ is text, not a formula */
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function csvRows(records, todayIso) {
    var rows = (records || []).map(function (r) { return employee(r, todayIso); });
    var out = [CSV_COLUMNS.join(',')];
    rows.forEach(function (r) {
      out.push([r.name, r.state, r.sepLabel, r.lastDay, r.due, r.daysLate,
        r.finalWages.toFixed(2), r.pto.hours, r.pto.amount.toFixed(2), r.totalDue.toFixed(2),
        r.accruing.toFixed(2), r.claimMax.toFixed(2), r.paidDay, r.status].map(csvCell).join(','));
    });
    return out;
  }
  function csv(records, todayIso) { return csvRows(records, todayIso).join('\r\n') + '\r\n'; }

  /* --------------------------------------------------------------- handoff */
  /* base64url without btoa/atob so the same code runs in the browser and in
   * the test runner, and a Korean or accented name survives the round trip. */
  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  function utf8Bytes(str) {
    var s = unescape(encodeURIComponent(String(str))), out = [];
    for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i) & 255);
    return out;
  }
  function bytesUtf8(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i] & 255);
    return decodeURIComponent(escape(s));
  }
  function b64url(str) {
    var b = utf8Bytes(str), out = '', i;
    for (i = 0; i + 2 < b.length; i += 3) {
      var n = (b[i] << 16) | (b[i + 1] << 8) | b[i + 2];
      out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
    }
    var left = b.length - i;
    if (left === 1) {
      var n1 = b[i] << 16;
      out += B64[(n1 >> 18) & 63] + B64[(n1 >> 12) & 63];
    } else if (left === 2) {
      var n2 = (b[i] << 16) | (b[i + 1] << 8);
      out += B64[(n2 >> 18) & 63] + B64[(n2 >> 12) & 63] + B64[(n2 >> 6) & 63];
    }
    return out;
  }
  function unb64url(str) {
    var s = String(str).replace(/=+$/, ''), bits = 0, acc = 0, bytes = [];
    for (var i = 0; i < s.length; i++) {
      var v = B64.indexOf(s.charAt(i));
      if (v < 0) throw new Error('bad base64');
      acc = (acc << 6) | v; bits += 6;
      if (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 255); }
    }
    return bytesUtf8(bytes);
  }

  function handoff(rec) {
    return '#x1.' + b64url(JSON.stringify({
      s: rec.state, p: rec.sep, l: rec.lastDay, y: rec.payday || '',
      f: rec.freq || 'biweekly', h: rec.hourly || 0, d: rec.hoursPerDay || 8,
      w: rec.finalWages || 0, t: rec.ptoHours || 0, r: rec.ptoRate || 0,
      o: rec.ptoPolicyPays ? 1 : 0, n: (rec.name || '').slice(0, 60)
    }));
  }
  function fromHandoff(hash) {
    if (!hash || hash.indexOf('#x1.') !== 0) return null;
    try {
      var p = JSON.parse(unb64url(hash.slice(4)));
      var code = String(p.s || '').toUpperCase();
      if (!ruleFor(code)) return null;
      if (SEPARATIONS.indexOf(p.p) < 0) return null;
      if (!parse(p.l)) return null;
      return {
        name: String(p.n || 'New termination').slice(0, 60),
        state: code, sep: p.p, lastDay: p.l, payday: parse(p.y) ? p.y : '',
        freq: CYCLE_DAYS[p.f] ? p.f : 'biweekly',
        hourly: num(p.h), hoursPerDay: num(p.d) || 8,
        finalWages: num(p.w), ptoHours: num(p.t), ptoRate: num(p.r),
        ptoPolicyPays: p.o === 1
      };
    } catch (e) { return null; }
  }

  /* ------------------------------------------------------------------ utils */
  function num(v) { var n = Number(v); return isFinite(n) && n > 0 ? n : 0; }
  function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
  function money(n) { return '$' + round2(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function fmt(n) { return '$' + round2(n).toFixed(2); }
  function pct(n) { return (round2(n * 100)).toFixed(n * 100 < 10 ? 1 : 0).replace(/\.0$/, '') + '%'; }

  return {
    VERSION: VERSION,
    HOLIDAYS: HOLIDAYS,
    SEPARATIONS: SEPARATIONS,
    SEPARATION_LABEL: SEPARATION_LABEL,
    PTO_TIER_LABEL: PTO_TIER_LABEL,
    CSV_COLUMNS: CSV_COLUMNS,
    rules: rules,
    ruleFor: ruleFor,
    states: states,
    deadlineRule: deadlineRule,
    ruleText: ruleText,
    dueDate: dueDate,
    pto: pto,
    penalty: penalty,
    checklist: checklist,
    employee: employee,
    summary: summary,
    csvRows: csvRows,
    csv: csv,
    handoff: handoff,
    fromHandoff: fromHandoff,
    parse: parse,
    iso: iso,
    addDays: addDays,
    addBusinessDays: addBusinessDays,
    diffDays: diffDays,
    round2: round2
  };
})();
