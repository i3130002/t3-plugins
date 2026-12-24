function price({counts, rates}) {
  return counts.map((tokens, index) => tokens * rates[index]);
}

function view() {
  return {metrics: ["input", "output", "savings"], accent: "teal"};
}
