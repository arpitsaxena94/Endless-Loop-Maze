FROM nginx:1.27-alpine

# Remove the default Nginx website.
RUN rm -rf /usr/share/nginx/html/*

# Copy the game and PWA assets into the web root.
COPY index.html /usr/share/nginx/html/index.html
COPY manifest.json /usr/share/nginx/html/manifest.json
COPY sw.js /usr/share/nginx/html/sw.js
COPY icon.svg /usr/share/nginx/html/icon.svg

# Use the project Nginx configuration.
COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 10000

CMD ["nginx", "-g", "daemon off;"]
