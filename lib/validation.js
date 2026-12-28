'use strict';

const { CATEGORIES, LICENSES } = require('./config');

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,39}$/;
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,79}$/;
const GITHUB_URL_PATTERN = /^https:\/\/github\.com\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/?$/;
const USERNAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{2,31}$/;

function cleanText(value) {
  return typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim() : '';
}

// Authors are a comma-separated list. Split, tidy spacing and drop duplicates
// (names are compared without case).
function splitAuthors(value) {
  if (typeof value !== 'string') return [];
  const seen = new Set();
  const names = [];
  for (const part of value.split(',')) {
    const name = part.replace(/\s+/g, ' ').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(name);
  }
  return names;
}

// The developer username is always the first author. Any names in the author
// field are co-authors and follow it.
function composeAuthorList(primary, coauthors) {
  return splitAuthors([primary, coauthors].filter((part) => typeof part === 'string' && part.trim()).join(', ')).join(', ');
}

function validateExtensionFields(input, options = {}) {
  const requireEmail = options.requireEmail !== false;
  const errors = {};
  const values = {};

  const name = cleanText(input.name);
  if (name.length < 2) errors.name = 'Enter a name of at least 2 characters.';
  else if (name.length > 80) errors.name = 'Keep the name under 80 characters.';
  values.name = name;

  const authorParts = splitAuthors(cleanText(input.author));
  const author = authorParts.join(', ');
  if (authorParts.some((name) => name.length > 60)) {
    errors.author = 'Keep each author name under 60 characters.';
  } else if (author.length > 200) {
    errors.author = 'Keep the author list under 200 characters.';
  }
  values.author = author;

  const email = cleanText(input.email);
  if (email) {
    if (email.length > 160 || !EMAIL_PATTERN.test(email)) errors.email = 'Enter a valid email address.';
  } else if (requireEmail) {
    errors.email = 'Enter a contact email address.';
  }
  values.email = email;
  values.emailPublic = input.emailPublic === true || input.emailPublic === 'yes' || input.emailPublic === 'on' || input.emailPublic === '1';

  const bio = cleanText(input.bio).replace(/\s+/g, ' ');
  if (bio.length < 5) errors.bio = 'Write a short bio of at least 5 characters.';
  else if (bio.length > 140) errors.bio = 'Keep the short bio to 140 characters or less.';
  values.bio = bio;

  const description = cleanText(input.description);
  if (description.length < 20) errors.description = 'Write a description of at least 20 characters.';
  else if (description.length > 5000) errors.description = 'Keep the description to 5000 characters or less.';
  values.description = description;

  const category = cleanText(input.category);
  if (!CATEGORIES.includes(category)) errors.category = 'Choose a category.';
  values.category = category;

  const version = cleanText(input.version);
  if (!VERSION_PATTERN.test(version)) errors.version = 'Use a version like 1.0.0 (letters, numbers, dots, dashes).';
  values.version = version;

  let githubUrl = cleanText(input.githubUrl);
  if (githubUrl) {
    if (githubUrl.length > 300 || !GITHUB_URL_PATTERN.test(githubUrl)) {
      errors.githubUrl = 'Enter a GitHub repository URL like https://github.com/owner/repo, or leave it empty.';
    } else {
      githubUrl = githubUrl.replace(/\/$/, '');
    }
  }
  values.githubUrl = githubUrl;

  const license = cleanText(input.license) || 'NONE';
  if (!LICENSES.includes(license)) {
    errors.license = 'Choose a license from the list, or NONE if the extension is not open source.';
  }
  values.license = license;

  return { ok: Object.keys(errors).length === 0, errors, values };
}

function validateAdminPassword(password, confirmPassword) {
  const errors = {};
  const value = typeof password === 'string' ? password : '';
  if (value.length < 12) {
    errors.password = 'Use a password of at least 12 characters.';
  } else if (value.length > 512) {
    errors.password = 'The password is too long.';
  }
  if (typeof confirmPassword === 'string' && confirmPassword !== value) {
    errors.confirmPassword = 'The passwords do not match.';
  }
  return { ok: Object.keys(errors).length === 0, errors, value };
}

// Email is the account identifier. There is no username.
function validateAdminAccount(input) {
  const errors = {};
  const values = {
    email: cleanText(input.email).toLowerCase(),
    password: typeof input.password === 'string' ? input.password : ''
  };
  if (!EMAIL_PATTERN.test(values.email) || values.email.length > 160) {
    errors.email = 'Enter a valid email address.';
  }
  Object.assign(errors, validateAdminPassword(input.password, input.confirmPassword).errors);
  return { ok: Object.keys(errors).length === 0, errors, values };
}

// Developer accounts use a username, a password, an optional email and a
// random auth ID. Email is never used to sign up or log in.
function validateDeveloperAccount(input) {
  const errors = {};
  const username = cleanText(input.username);
  if (!USERNAME_PATTERN.test(username)) {
    errors.username = 'Use 3 to 32 characters: letters, numbers, dots, dashes or underscores.';
  }
  const email = cleanText(input.email).toLowerCase();
  if (email && (email.length > 160 || !EMAIL_PATTERN.test(email))) {
    errors.email = 'Enter a valid email address, or leave it empty.';
  }
  Object.assign(errors, validateAdminPassword(input.password, input.confirmPassword).errors);
  return {
    ok: Object.keys(errors).length === 0,
    errors,
    values: {
      username,
      password: typeof input.password === 'string' ? input.password : '',
      email
    },
    emailSubscribed: Boolean(email)
  };
}

function validateDeveloperEmail(input) {
  const email = cleanText(input).toLowerCase();
  if (email && (email.length > 160 || !EMAIL_PATTERN.test(email))) {
    return { ok: false, value: email, error: 'Enter a valid email address, or leave it empty.' };
  }
  return { ok: true, value: email, error: '' };
}

function isValidSlug(value) {
  return typeof value === 'string' && SLUG_PATTERN.test(value);
}

module.exports = {
  validateExtensionFields,
  validateAdminAccount,
  validateAdminPassword,
  validateDeveloperAccount,
  validateDeveloperEmail,
  isValidSlug,
  cleanText,
  splitAuthors,
  composeAuthorList
};
