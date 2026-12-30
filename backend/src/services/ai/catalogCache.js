// Only the three public catalog loaders share entries. Never store a user, slot or voucher.
const entries = new Map();
const ttlMs = 20000;

function readCatalog(key, load) {
  const current = entries.get(key);
  if (current && Date.now() < current.expires) return current.promise;
  const promise = Promise.resolve().then(load).catch((err) => {
    if (entries.get(key)?.promise === promise) entries.delete(key);
    throw err;
  });
  entries.set(key, { promise, expires: Date.now() + ttlMs });
  return promise;
}

function invalidateCatalogOnWrite(schema) {
  schema.post([
    'save', 'insertMany', 'bulkWrite', 'updateOne', 'updateMany', 'replaceOne',
    'findOneAndUpdate', 'findOneAndReplace', 'findOneAndDelete', 'deleteOne', 'deleteMany',
  ], () => entries.clear());
}

module.exports = { readCatalog, invalidateCatalogOnWrite };
