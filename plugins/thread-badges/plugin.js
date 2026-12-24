function price({counts, rates}) {
  return counts.map((tokens, index) => tokens * rates[index]);
}

function view() {
  return {running: "teal", attention: "amber", idle: "slate", failed: "rose"};
}
