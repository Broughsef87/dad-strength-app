// ── Buyable amounts on the shopping list (FOR-439, H5) ────────────────────────
// The solver sums exact cook quantities ("0.75 cup dry chicken stock", "1.5
// each onion"). Nobody buys those. The LIST shows what goes in the cart: whole
// onions, a dozen eggs, a 32 oz carton of stock, 14.5 oz cans of tomatoes.
// The RECIPE keeps the exact amounts — this file is display-only and changes
// nothing the list stores (ticks are keyed on the stored qty and unit).
//
// "dry" is shown only where it means something: rice, beans, lentils, pasta.

export type QtyLine = { qty: number; unit: string; item?: string }

const trim = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, ''))

/** The exact amount, as the solver summed it. Stock on hand and recipes read this. */
export function exactQty(i: Pick<QtyLine, 'qty' | 'unit'>): string {
  const q = trim(i.qty)
  if (i.unit === 'oz' && i.qty >= 16) return `${q} oz · ${trim(i.qty / 16)} lb`
  return `${q} ${i.unit}`
}

const STOCK = /\b(stock|broth)\b/i
const CANNED_TOMATO = /\b(crushed|diced|fire-roasted diced|whole peeled|stewed)\b.*\btomato(es)?\b/i
const DRY_GOODS = /\b(rice|beans?|lentils?|pasta|orzo|acini|quinoa|farro|couscous|oats|noodles|spaghetti|penne|macaroni|barley|bulgur)\b/i

/** Cups in one 32 oz carton of stock. */
export const CARTON_CUPS = 4
/** One 14.5 oz can of tomatoes, in cups and in ounces. */
export const CAN_CUPS = 1.75
export const CAN_OZ = 14.5
// Shelf-floor arithmetic (0.1 + 0.2): a quantity a hair over a whole number is that whole number.
const up = (n: number) => Math.ceil(n - 1e-9)

/** What the dinners use, for a line whose pack is named beside it. A carton or a can is itself a
 *  pack, so those stay in cups or ounces; everything else already reads as an amount. */
export function neededQty(i: QtyLine): string {
  const item = i.item ?? ''
  return STOCK.test(item) || CANNED_TOMATO.test(item) ? exactQty({ qty: i.qty, unit: i.unit.replace(' dry', '') }) : buyableQty(i)
}

/** What goes in the cart, for one list line. Falls back to the exact amount for anything without a rule. */
export function buyableQty(i: QtyLine): string {
  // Nothing to buy: show the stored amount as it is, never a rounded-up 1.
  if (!(i.qty > 0)) return exactQty(i)
  const item = i.item ?? ''
  if (i.unit === 'each') {
    const n = Math.max(1, up(i.qty))
    if (/\beggs?\b/i.test(item) && n > 6) {
      const dozens = up(n / 12)
      return `${n} · ${dozens} dozen`
    }
    return String(n)
  }
  if (i.unit === 'clove') { const n = Math.max(1, up(i.qty)); return `${n} clove${n === 1 ? '' : 's'}` }
  if (STOCK.test(item) && (i.unit === 'cup dry' || i.unit === 'cup')) {
    const n = Math.max(1, up(i.qty / CARTON_CUPS))
    return `${n} carton${n === 1 ? '' : 's'} (32 oz)`
  }
  if (CANNED_TOMATO.test(item) && (i.unit === 'cup dry' || i.unit === 'cup' || i.unit === 'oz')) {
    const n = Math.max(1, up(i.unit === 'oz' ? i.qty / CAN_OZ : i.qty / CAN_CUPS))
    return `${n} can${n === 1 ? '' : 's'} (14.5 oz)`
  }
  if (i.unit === 'cup dry' && !DRY_GOODS.test(item)) return `${trim(i.qty)} cup`
  return exactQty(i)
}
