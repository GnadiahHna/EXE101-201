const mongoose = require('mongoose');
const { AiThread } = require('../models');

const collections = ['ai_agent_checkpoints', 'ai_agent_checkpoint_writes'];
let timer;
let running;

async function cleanupAiThreads(now = new Date()) {
  const db = mongoose.connection.db;
  // Include old soft deletions. MongoDB TTL may already have removed the guest parent.
  await AiThread.deleteMany({ $or: [
    { isArchived: true },
    { userId: null, expiresAt: { $type: 'date', $lte: now } },
  ] });
  for (const name of collections) {
    const collection = db.collection(name);
    const orphans = collection.aggregate([
      { $group: { _id: '$thread_id' } },
      { $lookup: {
        from: AiThread.collection.name, localField: '_id', foreignField: 'threadId',
        pipeline: [{ $project: { _id: 1 } }], as: 'parent',
      } },
      { $match: { 'parent.0': { $exists: false } } },
    ], { allowDiskUse: true });
    for await (const { _id } of orphans) {
      if (typeof _id === 'string') await collection.deleteMany({ thread_id: _id });
    }
  }
}

function startAiThreadCleanup() {
  if (timer) return;
  const run = () => {
    if (running) return;
    running = cleanupAiThreads()
      .catch((err) => console.error('AI thread cleanup failed', err.name))
      .finally(() => { running = null; });
  };
  run();
  timer = setInterval(run, 15 * 60 * 1000);
  timer.unref();
}

function stopAiThreadCleanup() {
  clearInterval(timer);
  timer = null;
  return running;
}

module.exports = { startAiThreadCleanup, stopAiThreadCleanup, cleanupAiThreads };
