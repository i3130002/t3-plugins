// Rates and counts are ordered as fresh input, cache reads, writes and output.
function price({counts, rates}) {
  return counts.map((count, index) => count * rates[index]);
}
