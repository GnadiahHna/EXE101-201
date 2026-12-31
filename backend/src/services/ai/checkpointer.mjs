import { createRequire } from 'node:module';
import { MemorySaver } from '@langchain/langgraph';
import { MongoDBSaver } from '@langchain/langgraph-checkpoint-mongodb';

const require = createRequire(import.meta.url);
const mongoose = require('mongoose');

let cachedClient = null;
let cachedDbName = null;
let cachedSaver = null;
let fallbackMemorySaver = null;

/**
 * Reuse Mongoose's underlying MongoClient for LangGraph MongoDBSaver.
 * Automatically re-binds if the active Mongoose connection/db changes (e.g. isolated test DBs).
 */
export function getCheckpointer() {
  if (mongoose.connection.readyState === 1) {
    const client = mongoose.connection.getClient();
    const dbName = mongoose.connection.name;

    if (client && dbName) {
      if (cachedSaver && cachedClient === client && cachedDbName === dbName) {
        return cachedSaver;
      }
      cachedClient = client;
      cachedDbName = dbName;
      cachedSaver = new MongoDBSaver({
        client,
        dbName,
        checkpointCollectionName: 'ai_agent_checkpoints',
        checkpointWritesCollectionName: 'ai_agent_checkpoint_writes',
      });
      return cachedSaver;
    }
  }

  if (!fallbackMemorySaver) {
    fallbackMemorySaver = new MemorySaver();
  }
  return fallbackMemorySaver;
}

export async function deleteThreadCheckpoints(threadId) {
  if (!threadId) return;
  const saver = getCheckpointer();
  if (saver && typeof saver.deleteThread === 'function') {
    await saver.deleteThread(String(threadId));
  }
}
