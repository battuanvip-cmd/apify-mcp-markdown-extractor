FROM apify/actor-node:24

COPY package*.json ./

RUN npm --quiet set progress=false \
 && npm install --omit=dev --no-optional \
 && echo "Node.js version:" \
 && node --version

COPY . ./

CMD ["npm", "start"]
