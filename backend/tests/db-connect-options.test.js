const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

const { connectDB, getMongoConnectOptions } = require('../src/config/db');

describe('MongoDB connection options by NODE_ENV (db.js)', () => {
  it('uses dev-only serverSelectionTimeoutMS=10000 and socketTimeoutMS=20000 without altering heartbeatFrequencyMS when NODE_ENV !== production', () => {
    for (const envName of ['development', 'test', '', undefined]) {
      const opts = getMongoConnectOptions(envName);
      assert.deepEqual(opts, {
        serverSelectionTimeoutMS: 10000,
        socketTimeoutMS: 20000,
      });
      assert.equal(Object.prototype.hasOwnProperty.call(opts, 'heartbeatFrequencyMS'), false);
    }
  });

  it('keeps driver defaults untouched (empty options) when NODE_ENV === production', () => {
    for (const envName of ['production', 'PRODUCTION', ' production ']) {
      const opts = getMongoConnectOptions(envName);
      assert.deepEqual(opts, {});
      assert.equal(opts.serverSelectionTimeoutMS, undefined);
      assert.equal(opts.socketTimeoutMS, undefined);
      assert.equal(opts.heartbeatFrequencyMS, undefined);
    }
  });

  it('connectDB passes environment-appropriate options to mongoose.connect', async () => {
    const origConnect = mongoose.connect;
    const origNodeEnv = process.env.NODE_ENV;
    const origLog = console.log;
    const captured = [];

    console.log = () => {};
    mongoose.connect = async (uri, opts) => {
      captured.push({ uri, opts });
      return mongoose;
    };

    try {
      process.env.NODE_ENV = 'development';
      await connectDB();

      process.env.NODE_ENV = 'production';
      await connectDB();

      assert.equal(captured.length, 2);
      assert.deepEqual(captured[0].opts, {
        serverSelectionTimeoutMS: 10000,
        socketTimeoutMS: 20000,
      });
      assert.deepEqual(captured[1].opts, {});
    } finally {
      mongoose.connect = origConnect;
      console.log = origLog;
      if (origNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = origNodeEnv;
    }
  });
});
