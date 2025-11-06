// simple-local-app.js
import express from "express";
const app = express();
app.get('/', (req, res) => res.send('Hello from local server!'));
app.listen(3000, () => console.log('local server 3000'));
