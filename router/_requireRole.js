/**
 * Role guards for routes that change or remove records.
 *
 * Several delete routes were mounted behind `verifyToken` alone. That only
 * proves somebody is signed in, not that they are allowed - so any role with a
 * valid token, a Lead filler included, could cancel a proforma invoice, cancel
 * a purchase order, or strip an employee's assigned company resources. The
 * navigation did not offer those screens to them, but the API is reachable
 * without the navigation.
 *
 * Expressed as a factory rather than one guard per route so that who may do
 * what is readable in one line at the route, next to the thing it protects.
 *
 *   router.delete('/:piId', verifytoken, requireRole(FINANCE), handler)
 *
 * Returns 403 with the roles that would be accepted, because "permission
 * denied" on its own leaves the caller guessing which login to use.
 */

/** Who may void a commercial document: a quotation, an invoice, an order. */
const COMMERCIAL = ['md', 'sales head'];

/** Who may void a purchase order - the buyer raises them, so they may cancel. */
const PURCHASING = ['md', 'sales head', 'Inventory Manager'];

/** Who may remove a product from the catalogue - the people who own stock. */
const STOCK = ['md', 'Inventory Manager', 'Stock Filler'];

/** Who may change employee records and the resources issued to them. */
const HR = ['md'];

function requireRole(allowed) {
  const roles = Array.isArray(allowed) ? allowed : [allowed];
  return function guard(req, res, next) {
    if (!roles.includes(req.user?.role)) {
      return res.status(403).json({
        message: `Permission denied. This action is for: ${roles.join(', ')}.`,
      });
    }
    return next();
  };
}

module.exports = { requireRole, COMMERCIAL, PURCHASING, HR, STOCK };
