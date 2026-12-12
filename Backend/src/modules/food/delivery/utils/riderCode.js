/**
 * A rider's readable ID: the first two letters of their first name and the
 * first six digits of their number, e.g. Arman on 7420895246 -> AR742089.
 * The database id (6a757c6dc5fe…) read as random to riders and support.
 *
 * ponytail: derived, not stored -- two riders could share one (same first two
 * letters and same first six digits); store a unique column if that happens.
 */
export function riderCode(partner) {
    const first = String(partner?.name || '').trim().split(/\s+/)[0] || '';
    const letters = first.replace(/[^a-z]/gi, '').slice(0, 2).toUpperCase().padEnd(2, 'X');
    const digits = String(partner?.phone || '').replace(/\D/g, '').slice(-10).slice(0, 6);
    return digits ? `${letters}${digits}` : null;
}
