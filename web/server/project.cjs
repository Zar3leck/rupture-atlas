'use strict'
// Fixed facts of the project, the same on every server that runs this image.
// They are not settings: no administrator can change them from the interface.
module.exports = Object.freeze({
  // Donation link of the project, shown in the footer of every page. Empty: the button stays hidden.
  DONATION_URL: 'https://ko-fi.com/zareleck',
  // Page of the project (its repository).
  PROJECT_URL: 'https://github.com/Zar3leck/rupture-atlas',
  // Address of the public site of Rupture Atlas (not part of this repository).
  SITE_URL: 'https://rupture-atlas.com',
})
