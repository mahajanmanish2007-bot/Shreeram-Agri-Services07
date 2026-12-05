'use strict';

const express = require('express');
const Database = require('better-sqlite3');
const path = require('node:path');
const fs = require('node:fs');

const SERVICES = new Set([
  'Tractor',
  'Crop Harvesting',
  'Trolley',
  'Tiller',
  'Manual Seed Sowing'
]);
const TOPICS = new Set([
  '',
  'Booking a service',
  'Tractor service',
  'Crop harvesting',
  'Trolley',
  'Tiller',
  'Manual seed sowing',
  'Other'
]);
const MOBILE_PATTERN = /^[6-9]\d{9}$/;

function text(value, maxLength) {
  return typeof value === 'string' && value.trim().length <= maxLength
    ? value.trim()
    : null;
}

function validDate(value) {
  if (value === '') return true;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function createApp(options = {}) {
  const databasePath = options.databasePath || path.join(__dirname, 'data', 'requests.sqlite');
  const frontendPath = options.frontendPath || path.join(__dirname, '..', 'frontend');
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });

  const database = new Database(databasePath);
  database.pragma('journal_mode = WAL');
  database.exec(`
    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      service TEXT NOT NULL,
      preferred_date TEXT,
      village TEXT,
      notes TEXT,
      language TEXT NOT NULL CHECK (language IN ('en', 'mr')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    CREATE TABLE IF NOT EXISTS contact_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      topic TEXT NOT NULL,
      message TEXT NOT NULL,
      language TEXT NOT NULL CHECK (language IN ('en', 'mr')),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
  `);

  const insertBooking = database.prepare(`
    INSERT INTO bookings (name, phone, service, preferred_date, village, notes, language)
    VALUES (@name, @phone, @service, @preferredDate, @village, @notes, @language)
  `);
  const insertContact = database.prepare(`
    INSERT INTO contact_messages (name, phone, topic, message, language)
    VALUES (@name, @phone, @topic, @message, @language)
  `);

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb', strict: true }));

  const requestCounts = new Map();
  app.use('/api', (req, res, next) => {
    const now = Date.now();
    const key = req.ip;
    const current = requestCounts.get(key);
    if (!current || now - current.startedAt >= 60_000) {
      requestCounts.set(key, { startedAt: now, count: 1 });
      return next();
    }

    current.count += 1;
    if (current.count > 30) {
      return res.status(429).json({ error: 'Too many requests. Please try again shortly.' });
    }
    next();
  });

  app.get('/api/health', (req, res) => {
    database.prepare('SELECT 1').get();
    res.json({ status: 'ok' });
  });

  app.post('/api/bookings', (req, res) => {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({ error: 'A JSON request body is required.' });
    }

    const name = text(body.name, 100);
    const phone = text(body.phone, 10);
    const service = text(body.service, 40);
    const preferredDate = body.preferredDate === undefined ? '' : body.preferredDate;
    const village = body.village === undefined ? '' : text(body.village, 160);
    const notes = body.notes === undefined ? '' : text(body.notes, 1000);
    const language = body.language;

    if (!name || name.length < 2 || !phone || !MOBILE_PATTERN.test(phone) ||
        !service || !SERVICES.has(service) || !validDate(preferredDate) ||
        village === null || notes === null || !['en', 'mr'].includes(language)) {
      return res.status(400).json({ error: 'Please check the booking details and try again.' });
    }

    const result = insertBooking.run({
      name,
      phone,
      service,
      preferredDate: preferredDate || null,
      village: village || null,
      notes: notes || null,
      language
    });
    res.status(201).json({ success: true, id: Number(result.lastInsertRowid) });
  });

  app.post('/api/contact', (req, res) => {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({ error: 'A JSON request body is required.' });
    }

    const name = text(body.name, 100);
    const phone = text(body.phone, 10);
    const topic = body.topic === undefined ? '' : body.topic;
    const message = text(body.message, 3000);
    const language = body.language;

    if (!name || name.length < 2 || !phone || !MOBILE_PATTERN.test(phone) ||
        typeof topic !== 'string' || !TOPICS.has(topic) ||
        !message || message.length < 4 || !['en', 'mr'].includes(language)) {
      return res.status(400).json({ error: 'Please check the message details and try again.' });
    }

    const result = insertContact.run({
      name,
      phone,
      topic: topic || 'General enquiry',
      message,
      language
    });
    res.status(201).json({ success: true, id: Number(result.lastInsertRowid) });
  });

  app.get('/', (req, res) => res.redirect('/html/home.html'));
  app.use(express.static(frontendPath, { extensions: ['html'] }));
  app.use('/api', (req, res) => res.status(404).json({ error: 'API endpoint not found.' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Request body must be valid JSON.' });
    }
    if (error.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Request body is too large.' });
    }
    console.error('Request failed:', error.message);
    res.status(500).json({ error: 'The request could not be completed.' });
  });

  return { app, close: () => database.close() };
}

module.exports = { createApp };
