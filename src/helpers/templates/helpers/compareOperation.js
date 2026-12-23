const compare = (operation, left, right) => {
  switch (operation) {
    case '>=':
      return left >= right;
    case '>':
      return left > right;
    case '===':
      return left === right;
    case '==':
      return left == right;
    case '<':
      return left < right;
    case '<=':
      return left <= right;
    default: 
      return true;
  }
}

export default compare;