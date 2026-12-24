/**
 * Cancellation instead of deletion.
 *
 * Deleting a lead enquiry used to leave its quotations, conversions and
 * invoices pointing at nothing — 24 of 43 quoted enquiry numbers and 17 of 49
 * converted ones referred to records that no longer existed, which is why the
 * funnel could not be reconstructed from the data.
 *
 * Nothing here is removed. Records are marked cancelled and hidden from normal
 * queries by a schema hook, so a query added later cannot forget the filter.
 *
 * Usage:
 *   const cancellable = require('./_cancellable');
 *   cancellable(MySchema);
 *
 * To include cancelled records deliberately:
 *   Model.find({ ... }).setOptions({ includeCancelled: true })
 */

module.exports = function cancellable(schema) {
  schema.add({
    isCancelled: { type: Boolean, default: false, index: true },
    cancelledAt: { type: Date },
    cancelledBy: { type: String, trim: true },
    cancelReason: { type: String, trim: true },
  });

  // Every read path that could surface a cancelled record.
  const READ_HOOKS = [
    'find', 'findOne', 'findOneAndUpdate', 'findOneAndDelete',
    'findOneAndReplace', 'countDocuments', 'count', 'distinct',
  ];

  for (const op of READ_HOOKS) {
    schema.pre(op, function hideCancelled(next) {
      const opts = typeof this.getOptions === 'function' ? this.getOptions() : {};
      if (!opts.includeCancelled) {
        // `$ne: true` rather than `false`, so documents written before this
        // field existed are still returned.
        this.where({ isCancelled: { $ne: true } });
      }
      next();
    });
  }

  schema.pre('aggregate', function hideCancelledInPipeline(next) {
    if (this.options && this.options.includeCancelled) return next();
    this.pipeline().unshift({ $match: { isCancelled: { $ne: true } } });
    next();
  });

  /**
   * Mark matching documents cancelled. Returns the number affected.
   * Cancelling something already cancelled is a no-op, not an error.
   */
  schema.statics.cancelWhere = async function cancelWhere(filter, { by, reason } = {}) {
    // Only records not already cancelled, so re-cancelling changes nothing
    // and the original attribution survives.
    const res = await this.updateMany({ ...filter, isCancelled: { $ne: true } }, {
      $set: {
        isCancelled: true,
        cancelledAt: new Date(),
        cancelledBy: by || '',
        cancelReason: reason || '',
      },
    }).setOptions({ includeCancelled: true });
    return res.modifiedCount ?? 0;
  };

  /** Put a cancelled record back into circulation. */
  schema.statics.restoreWhere = async function restoreWhere(filter) {
    const res = await this.updateMany(filter, {
      $set: { isCancelled: false },
      $unset: { cancelledAt: '', cancelledBy: '', cancelReason: '' },
    }).setOptions({ includeCancelled: true });
    return res.modifiedCount ?? 0;
  };
};
