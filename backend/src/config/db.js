const mongoose = require('mongoose');
const env = require('./env');

const DEV_MONGO_CONNECT_OPTIONS = Object.freeze({
  serverSelectionTimeoutMS: 10000,
  socketTimeoutMS: 20000,
});

function getMongoConnectOptions(nodeEnv = process.env.NODE_ENV) {
  if (String(nodeEnv || '').trim().toLowerCase() === 'production') {
    return {};
  }
  return { ...DEV_MONGO_CONNECT_OPTIONS };
}

const connectDB = async () => {
  await mongoose.connect(env.mongoUri, getMongoConnectOptions());
  console.log('MongoDB connected');
};

const disconnectDB = async () => {
  await mongoose.disconnect();
  console.log('MongoDB disconnected');
};

module.exports = { connectDB, disconnectDB, getMongoConnectOptions, DEV_MONGO_CONNECT_OPTIONS };
