FROM postgres:17-alpine
RUN apk add --no-cache openssh-server zsh git ripgrep make gcc musl-dev && adduser -D -s /bin/zsh tester && passwd -d tester && mkdir -p /run/sshd /home/tester/.ssh && chown -R tester:tester /home/tester/.ssh
ENTRYPOINT []
CMD ["sh","-ec","ssh-keygen -A && exec /usr/sbin/sshd -D -e -o PasswordAuthentication=no -o PermitRootLogin=no"]
