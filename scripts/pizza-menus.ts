const lunch = '"The Roma is a Margherita pizza. The Roma has a thin and crispy base. The Roma has mozzarella and tomato toppings."';
const dinner =
  '"The Brooklyn is an American pizza. The Brooklyn has a deep pan base. The Brooklyn has pepperoni sausage, mozzarella and tomato toppings."';
export const cases = {
  original: [lunch, dinner],
  contrast: [
    '"The Roma is a Margherita pizza. It has a thin and crispy base. Its toppings are mozzarella and tomato. Pepperoni sausage is not included."',
    '"The Brooklyn is an American pizza with a deep pan base. It has pepperoni sausage and mozzarella toppings. Tomato is available on request but is not included."',
  ],
};
