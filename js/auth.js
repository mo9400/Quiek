/**
 * Qwick — Supabase Auth
 */
(function () {
  window.QwickAuth = {
    db() { return QwickDB.getClient(); },

    async getSession() {
      const { data } = await this.db().auth.getSession();
      return data.session;
    },

    async getUser() {
      const session = await this.getSession();
      return session ? session.user : null;
    },

    onAuthChange(callback) {
      return this.db().auth.onAuthStateChange(function (event, session) {
        callback(event, session);
      });
    },

    async signUp(email, password, fullName) {
      const { data, error } = await this.db().auth.signUp({
        email: email.trim(),
        password: password,
        options: { data: { full_name: fullName || '' } },
      });
      if (error) throw error;
      return data;
    },

    async signIn(email, password) {
      const { data, error } = await this.db().auth.signInWithPassword({
        email: email.trim(),
        password: password,
      });
      if (error) throw error;
      return data;
    },

    async signOut() {
      const { error } = await this.db().auth.signOut();
      if (error) throw error;
    },
  };
})();
