// Runs inside ad.js on the publisher's page: is this the home or the pricing
// page? Written as browser source so the tag and its test share one copy.
// "/" with a query of its own (?restaurant=12) is a content page; one with only
// campaign parameters is still the home page.
export const ENTRY_PAGE_SNIPPET = `
    function isEntryPage(path, search) {
      var p = (path || '/').replace(/\\/+$/, '').toLowerCase();
      if (p === '/pricing') return true;
      if (p !== '') return false;
      var parts = (search || '').replace(/^\\?/, '').split('&');
      for (var i = 0; i < parts.length; i++) {
        if (parts[i] && !/^(utm_|ref=|src=|source=|fbclid=|gclid=|msclkid=)/i.test(parts[i])) return false;
      }
      return true;
    }`;
